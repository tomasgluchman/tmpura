#!/bin/bash
TITLE="VS Code cache"
OS=darwin; RECOMMENDED=yes
BLOCKED_BY="Visual Studio Code.app"; BLOCKED_NAME="VS Code"
scan() {
  { children "$HOME/Library/Application Support/Code/Cache"
    children "$HOME/Library/Application Support/Code/CachedData"; } | sized
}
. "${CLEANSH_LIB:-${0%/*}/../lib}/task.sh"
