#!/bin/bash
TITLE="npm: whole cache"
RECOMMENDED=yes
RISK_NOTE="packages are downloaded again on next install"
COMMAND="npm cache clean --force"
scan() { command -v npm >/dev/null || return 0; item_cmd "$(dir_kb "$HOME/.npm/_cacache")"; }
run_cmd() { npm cache clean --force; }
. "${TMPURA_LIB:-${0%/*}/../lib}/task.sh"
