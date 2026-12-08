#!/bin/bash
TITLE="Go: build cache"
RECOMMENDED=yes
RISK_NOTE="the next build is slower"
COMMAND="go clean -cache"
scan() {
  command -v go >/dev/null || return 0
  item_cmd "$(dir_kb "$(go env GOCACHE)")"
  option_cmd modcache "also downloaded modules (go clean -modcache; downloaded again on the next build)" "$(dir_kb "$(go env GOMODCACHE)")"
}
run_cmd() { if [ "${1:-}" = modcache ]; then go clean -modcache; else go clean -cache; fi; }
. "${CLEANSH_LIB:-${0%/*}/../lib}/task.sh"
