#!/bin/bash
TITLE="uv: whole cache"
RECOMMENDED=yes
RISK_NOTE="packages are downloaded again on next install"
COMMAND="uv cache clean"
TIMEOUT=180
scan() { command -v uv >/dev/null && item_cmd "$(dir_kb "$HOME/.cache/uv")"; }
run_cmd() { uv cache clean; }
. "${CLEANSH_LIB:-${0%/*}/../lib}/task.sh"
