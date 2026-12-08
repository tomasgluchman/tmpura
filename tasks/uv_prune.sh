#!/bin/bash
TITLE="uv: prune unused cache entries"
RECOMMENDED=yes
COMMAND="uv cache prune"
TIMEOUT=60 # uv waits while another uv process uses the cache
scan() { command -v uv >/dev/null && item_cmd; }
run_cmd() { uv cache prune; }
. "${CLEANSH_LIB:-${0%/*}/../lib}/task.sh"
