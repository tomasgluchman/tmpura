#!/bin/bash
TITLE="VS Code cache"
OS=darwin; RECOMMENDED=yes
RISK_NOTE="VS Code starts slower once and reloads extension data; settings and open files are kept"
BLOCKED_BY="Visual Studio Code.app"; BLOCKED_NAME="VS Code"
scan() {
  { children "$HOME/Library/Application Support/Code/Cache"
    children "$HOME/Library/Application Support/Code/CachedData"; } | sized
}
. "${TMPURA_LIB:-${0%/*}/../lib}/task.sh"
