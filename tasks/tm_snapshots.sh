#!/bin/bash
TITLE="Time Machine: thin local snapshots"
SECTION=files; OS=darwin
RISK_NOTE="you lose local hourly file versions; backups on the Time Machine disk stay"
COMMAND="tmutil thinlocalsnapshots / 20000000000 4"
scan() {
  local n; n=$(tmutil listlocalsnapshots / 2>/dev/null | grep -c TimeMachine)
  [ "$n" -gt 0 ] || return 0
  note "$n local snapshots"; item_cmd
}
run_cmd() { tmutil thinlocalsnapshots / 20000000000 4; }
. "${CLEANSH_LIB:-${0%/*}/../lib}/task.sh"
