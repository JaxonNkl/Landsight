#!/bin/sh
# Buduje _site/ i publikuje na gałęzi gh-pages (GitHub Pages).
set -e
cd "$(dirname "$0")/.."
python3 scripts/check_i18n.py
./scripts/build_pages.sh
TMP=$(mktemp -d)
git worktree add -q "$TMP" gh-pages 2>/dev/null || git worktree add -q -B gh-pages "$TMP" origin/gh-pages
find "$TMP" -mindepth 1 -maxdepth 1 ! -name .git -exec rm -rf {} +
cp -r _site/. "$TMP"/
git -C "$TMP" add -A
if git -C "$TMP" diff --cached --quiet; then echo "Brak zmian do wdrożenia."; else
  git -C "$TMP" commit -q -m "Wdrożenie $(git rev-parse --short HEAD)"
  git push -q origin gh-pages && echo "Wdrożono na gh-pages."
fi
git worktree remove --force "$TMP"
