#!/bin/bash
TITLE="uv: whole cache"
RECOMMENDED=yes
RISK_NOTE="packages are downloaded again on next install"
COMMAND="uv cache clean"
TIMEOUT=180
scan() { command -v uv >/dev/null || return 0; item_cmd "$(dir_kb "$HOME/.cache/uv")"; }
run_cmd() { uv cache clean; }
. "${TMPURA_LIB:-${0%/*}/../lib}/task.sh"
