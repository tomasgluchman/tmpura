#!/bin/bash
TITLE="Adobe cache (~/Library/Caches/Adobe)"
OS=darwin; RECOMMENDED=yes
RISK_NOTE="Adobe apps start slower and rebuild previews, fonts and caches the first time"
BLOCKED_BY="/Adobe"; BLOCKED_NAME="Adobe apps"
scan() { children "$HOME/Library/Caches/Adobe" | sized; }
. "${TMPURA_LIB:-${0%/*}/../lib}/task.sh"
