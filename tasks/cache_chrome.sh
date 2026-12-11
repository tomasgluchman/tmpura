#!/bin/bash
TITLE="Google apps cache (~/Library/Caches/Google)"
OS=darwin; RECOMMENDED=yes
RISK_NOTE="Chrome and other Google apps load pages and updates more slowly at first, until the cache refills; you stay signed in"
BLOCKED_BY="Google Chrome.app"; BLOCKED_NAME=Chrome
scan() { children "$HOME/Library/Caches/Google" | sized; }
. "${TMPURA_LIB:-${0%/*}/../lib}/task.sh"
