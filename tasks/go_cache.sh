#!/bin/bash
TITLE="Go: build cache"
RECOMMENDED=yes
RISK_NOTE="the next build is slower"
COMMAND="go clean -cache"
scan() { command -v go >/dev/null && item_cmd "$(dir_kb "$(go env GOCACHE)")"; }
run_cmd() { go clean -cache; }
. "${CLEANSH_LIB:-${0%/*}/../lib}/task.sh"
