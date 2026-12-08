#!/bin/bash
TITLE="Homebrew: old versions and downloads"
SECTION=installs; RECOMMENDED=yes
COMMAND="brew cleanup --prune=30"
scan() { command -v brew >/dev/null && item_cmd; }
run_cmd() { brew cleanup --prune=30; }
. "${CLEANSH_LIB:-${0%/*}/../lib}/task.sh"
