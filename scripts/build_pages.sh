#!/bin/sh
# Buduje statyczną wersję strony (dla GitHub Pages) do katalogu _site/.
set -e
cd "$(dirname "$0")/.."
rm -rf _site && mkdir -p _site
cp -r site/data site/assets site/content site/legal site/teren3d.html _site/
cp docs/hero.jpg _site/og.jpg
# LANDSIGHT_API=1: wersja z backendem (Cloudflare Worker); bez tego sama strona demo (GitHub Pages)
if [ "${LANDSIGHT_API:-0}" = "1" ]; then API=true; else API=false; fi
# paywall (Paddle przez backend Cloud Run): LANDSIGHT_PAYWALL=1 i BACKEND_URL=https://…run.app; tylko z API
PAY=false; BACKEND=""
if [ "$API" = true ] && [ "${LANDSIGHT_PAYWALL:-0}" = "1" ] && [ -n "${BACKEND_URL:-}" ]; then
  case "$BACKEND_URL" in https://*) PAY=true; BACKEND=$(printf '%s' "$BACKEND_URL" | sed 's|/*$||; s|[^A-Za-z0-9:/._-]||g') ;; esac
fi
printf 'window.LS_CONFIG = { api: %s, print: true, paywall: %s, backend: "%s" };\n' "$API" "$PAY" "$BACKEND" > _site/assets/config.js
{
  printf '%s' '<!doctype html><html lang="pl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">'
  printf '%s' '<meta name="description" content="Landsight: satellite property risk report. Flood, heat, greenery and nearby change from Sentinel-2 data.">'
  printf '%s' '<meta property="og:title" content="Landsight — See the land before you sign"><meta property="og:description" content="Check property risks, local zoning and the history of a place in Poland."><meta property="og:image" content="og.jpg"><meta name="twitter:card" content="summary_large_image">'
  printf '%s' '<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 28 28%22%3E%3Ccircle cx=%2214%22 cy=%2214%22 r=%2212%22 fill=%22none%22 stroke=%22%23A83C23%22 stroke-width=%222.4%22/%3E%3Ccircle cx=%2214%22 cy=%2214%22 r=%223%22 fill=%22%23A83C23%22/%3E%3C/svg%3E">'
  printf '%s' '<style>:root{color-scheme:light;padding-top:env(safe-area-inset-top);padding-bottom:env(safe-area-inset-bottom)}body{margin:0;font:14px system-ui,sans-serif}img{max-width:100%}[hidden]{display:none!important}</style></head><body>'
  cat site/index.html
  printf '%s' '</body></html>'
} > _site/index.html
# pliki strony pod adresem z hashem treści (assets/v/<hash>/), więc przeglądarka trzyma je rok bez sprawdzania;
# biblioteki w vendor/ mają wersję w nazwie, dane demo zmieniają się rzadko (_headers czyta Cloudflare Workers i Pages)
# terrain3d.js obok app.js, bo app.js wczytuje go przez import("./terrain3d.js")
H=$(cat site/assets/app.js site/assets/i18n.js site/assets/styles.css site/assets/terrain3d.js | sha256sum | cut -c1-10)
mkdir -p "_site/assets/v/$H" && cp site/assets/app.js site/assets/i18n.js site/assets/styles.css site/assets/terrain3d.js "_site/assets/v/$H/"
sed "s#\"assets/app.js\"#\"assets/v/$H/app.js\"#; s#\"assets/i18n.js\"#\"assets/v/$H/i18n.js\"#; s#\"assets/styles.css\"#\"assets/v/$H/styles.css\"#" _site/index.html > _site/index.hashed.html
mv _site/index.hashed.html _site/index.html
grep -q "assets/v/$H/app.js" _site/index.html || { echo "build: brak odnośnika do assets/v/$H/app.js" >&2; exit 1; }
cat > _site/_headers <<'EOF'
/assets/v/*
  Cache-Control: public, max-age=31536000, immutable
/assets/vendor/*
  Cache-Control: public, max-age=31536000, immutable
/data/*
  Cache-Control: public, max-age=86400, stale-while-revalidate=604800
/osm/*
  Cache-Control: public, max-age=86400, stale-while-revalidate=604800
EOF
touch _site/.nojekyll
echo "Zbudowano _site/"
