#!/bin/bash
TITLE="Logs older than 30 days (~/Library/Logs)"
OS=darwin; RECOMMENDED=yes
RISK_NOTE="old app logs are lost, which matters only when you look into an old problem"
scan() { find "$HOME/Library/Logs" -type f -mtime +30 -print0 2>/dev/null | sized; }
. "${TMPURA_LIB:-${0%/*}/../lib}/task.sh"
