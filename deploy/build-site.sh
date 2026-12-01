#!/usr/bin/env bash
# Builds the GitHub Pages site: only the app's own files (never backend/, tests/ or deploy/), stamped with the build.
set -euo pipefail
cd "$(dirname "$0")/.."
VER=$(cat VERSION | tr -d '[:space:]'); SHA=${GITHUB_SHA:-local}; S7=${SHA:0:7}; NOW=$(date +%s)000
rm -rf _site && mkdir -p _site
cp -R index.html sw.js manifest.webmanifest .nojekyll assets icons ocr _site/
sed -i "s|const AXIS_BUILD={version:'[^']*',commit:'[^']*',time:[0-9]*}|const AXIS_BUILD={version:'v$VER',commit:'$SHA',time:$NOW}|" _site/index.html
sed -i "s|const CACHE = 'kl-journal-v[^']*';|const CACHE = 'kl-journal-v$VER-$S7';|" _site/sw.js
grep -q "commit:'$SHA'" _site/index.html || { echo "::error::build stamp missing in index.html"; exit 1; }
grep -q "kl-journal-v$VER-$S7" _site/sw.js || { echo "::error::cache name not stamped in sw.js"; exit 1; }
echo "Site built for v$VER ($S7): $(find _site -type f | wc -l) files."
