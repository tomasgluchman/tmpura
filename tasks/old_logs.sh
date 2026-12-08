#!/bin/bash
TITLE="Logs older than 30 days (~/Library/Logs)"
OS=darwin; RECOMMENDED=yes
scan() { find "$HOME/Library/Logs" -type f -mtime +30 -print0 2>/dev/null | sized; }
. "${CLEANSH_LIB:-${0%/*}/../lib}/task.sh"
