#!/bin/sh
# Buduje statyczną wersję strony (dla GitHub Pages) do katalogu _site/.
set -e
cd "$(dirname "$0")/.."
rm -rf _site && mkdir -p _site
cp -r site/data site/assets site/content _site/
cp docs/hero.jpg _site/og.jpg
# LANDSIGHT_API=1: wersja z backendem (Cloudflare Worker); bez tego sama strona demo (GitHub Pages)
if [ "${LANDSIGHT_API:-0}" = "1" ]; then API=true; else API=false; fi
printf 'window.LS_CONFIG = { api: %s, print: true };\n' "$API" > _site/assets/config.js
{
  printf '%s' '<!doctype html><html lang="pl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">'
  printf '%s' '<meta name="description" content="Landsight: satellite property risk report. Flood, heat, greenery and nearby change from Sentinel-2 data.">'
  printf '%s' '<meta property="og:title" content="Landsight — See the land before you sign"><meta property="og:description" content="Satellite property risk report built on real Sentinel-2 data."><meta property="og:image" content="og.jpg"><meta name="twitter:card" content="summary_large_image">'
  printf '%s' '<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 28 28%22%3E%3Ccircle cx=%2214%22 cy=%2214%22 r=%2212%22 fill=%22none%22 stroke=%22%232440D6%22 stroke-width=%222.4%22/%3E%3Ccircle cx=%2214%22 cy=%2214%22 r=%223%22 fill=%22%232440D6%22/%3E%3C/svg%3E">'
  printf '%s' '<style>:root{color-scheme:light;padding-top:env(safe-area-inset-top);padding-bottom:env(safe-area-inset-bottom)}body{margin:0;font:14px system-ui,sans-serif}img{max-width:100%}[hidden]{display:none!important}</style></head><body>'
  cat site/index.html
  printf '%s' '</body></html>'
} > _site/index.html
touch _site/.nojekyll
echo "Zbudowano _site/"
