#!/bin/bash
TITLE="Empty the Trash"
SECTION=files; OS=darwin
RISK_NOTE="cannot be undone"
COMMAND="rm -rf ~/.Trash/*"
scan() {
  readable "$HOME/.Trash" || return 0
  children "$HOME/.Trash" | sized
}
. "${TMPURA_LIB:-${0%/*}/../lib}/task.sh"
