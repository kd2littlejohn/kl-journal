#!/usr/bin/env bash
# Browser tests: the real app against the real backend (on the Apps Script stand-in), plus the new app against
# the previous backend (older-server compatibility).
set -euo pipefail
cd "$(dirname "$0")/../.."
python3 -m http.server 8010 --directory . >/tmp/axsite.log 2>&1 & SITE=$!
trap 'kill $SITE $API 2>/dev/null || true' EXIT
node tests/e2e/server.js >/tmp/axapi.log 2>&1 & API=$!; sleep 1.5
python3 tests/e2e/e2e_notify.py
python3 tests/e2e/e2e_pioneer.py
python3 tests/e2e/e2e_redwood.py
python3 tests/e2e/e2e_quiet.py
python3 tests/e2e/e2e_display.py
kill $API; sleep 0.5
CODE=tests/fixtures/Code.v59.gs node tests/e2e/server.js >/tmp/axapi.log 2>&1 & API=$!; sleep 1.5
python3 tests/e2e/compat_old_backend.py
