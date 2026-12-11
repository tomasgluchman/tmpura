#!/bin/bash
TITLE="uv: prune unused cache entries"
RECOMMENDED=yes
COMMAND="uv cache prune"
RISK_NOTE="packages no current project uses are downloaded again if a project needs them"
TIMEOUT=60 # uv waits while another uv process uses the cache
scan() { command -v uv >/dev/null || return 0; item_cmd; }
run_cmd() { uv cache prune; }
. "${TMPURA_LIB:-${0%/*}/../lib}/task.sh"
