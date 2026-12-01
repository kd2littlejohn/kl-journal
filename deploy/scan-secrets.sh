#!/usr/bin/env bash
# Fails the release if anything that looks like a credential is in the files about to be published or committed.
set -euo pipefail
cd "$(dirname "$0")/.."
pat='(sk-[A-Za-z0-9_-]{20,}|sk-ant-[A-Za-z0-9_-]{10,}|GOCSPX-[A-Za-z0-9_-]{10,}|AIza[0-9A-Za-z_-]{30,}|ya29\.[0-9A-Za-z_-]{20,}|1//0[0-9A-Za-z_-]{30,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|"refresh_token"\s*:\s*"[^"]{10,}"|xox[baprs]-[0-9A-Za-z-]{10,}|gh[pousr]_[0-9A-Za-z]{30,})'
# embedded images (data: URIs) are random base64 and can look like keys by chance, so they're blanked out first
hits=""
while IFS= read -r -d '' f; do
  case "$f" in ocr/*|deploy/scan-secrets.sh|package-lock.json) continue;; esac
  m=$(sed -E 's#data:[a-z]+/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+#data:…#g' "$f" 2>/dev/null | grep -IEon "$pat" | head -3 || true)
  [ -n "$m" ] && hits="$hits$f:$m"$'\n'
done < <(git ls-files -z --cached --others --exclude-standard)
# the old shared key must never come back into the backend source
key=$(grep -nE "^const KEY = '[^']+'" backend/Code.gs || true)
if [ -n "$hits$key" ]; then echo "::error::Possible secret in the repository:"; echo "$hits$key" | sed -E 's/(.{0,60}).*/\1…/'; exit 1; fi
echo "No secrets found in $(git ls-files --cached --others --exclude-standard | wc -l) files."
