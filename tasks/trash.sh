#!/bin/bash
TITLE="Empty the Trash"
SECTION=files; OS=darwin
RISK_NOTE="cannot be undone"
COMMAND="rm -rf ~/.Trash/*"
scan() {
  ls "$HOME/.Trash" >/dev/null 2>&1 || { note "cannot read the Trash (the terminal lacks Full Disk Access)"; return 0; }
  children "$HOME/.Trash" | sized
}
. "${CLEANSH_LIB:-${0%/*}/../lib}/task.sh"
