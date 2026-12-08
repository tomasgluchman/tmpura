#!/bin/bash
TITLE="npm logs and npx packages older than 30 days"
RECOMMENDED=yes
scan() {
  { find "$HOME/.npm/_logs" -type f -mtime +30 -print0
    find "$HOME/.npm/_npx" -mindepth 1 -maxdepth 1 -mtime +30 -print0; } 2>/dev/null | sized
}
. "${CLEANSH_LIB:-${0%/*}/../lib}/task.sh"
