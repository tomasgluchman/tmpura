#!/bin/bash
TITLE="bun: whole cache"
RECOMMENDED=yes
RISK_NOTE="packages are downloaded again on next install"
COMMAND="bun pm cache rm"
scan() { command -v bun >/dev/null || return 0; item_cmd "$(dir_kb "$HOME/.bun/install/cache")"; }
run_cmd() { bun pm cache rm; }
. "${TMPURA_LIB:-${0%/*}/../lib}/task.sh"
