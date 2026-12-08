#!/bin/bash
TITLE="Google apps cache (~/Library/Caches/Google)"
OS=darwin; RECOMMENDED=yes
BLOCKED_BY="Google Chrome.app"; BLOCKED_NAME=Chrome
scan() { children "$HOME/Library/Caches/Google" | sized; }
. "${CLEANSH_LIB:-${0%/*}/../lib}/task.sh"
