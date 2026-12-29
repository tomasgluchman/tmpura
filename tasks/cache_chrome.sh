#!/bin/bash
TITLE="Chrome cache (~/Library/Caches/Google/Chrome*)"
OS=darwin; RECOMMENDED=yes
RISK_NOTE="Chrome loads pages more slowly at first, until the cache refills; you stay signed in"
BLOCKED_BY="Google Chrome( [A-Za-z]+)*\.app"; BLOCKED_NAME=Chrome
# Only Chrome's own folders (Chrome, Chrome Beta, Chrome Canary, …). Android Studio keeps its Local History, which
# nothing brings back, in AndroidStudio<version> next to them, and other Google apps are not checked for being open.
scan() { find "$HOME/Library/Caches/Google" -mindepth 1 -maxdepth 1 -type d \( -name Chrome -o -name "Chrome *" \) -print0 2>/dev/null | sized; }
. "${TMPURA_LIB:-${0%/*}/../lib}/task.sh"
