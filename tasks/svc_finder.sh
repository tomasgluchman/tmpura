#!/bin/bash
TITLE="Restart Finder"
SECTION=services; OS=darwin; RECOMMENDED=no
RISK_NOTE="closes Finder windows and interrupts running copies"
COMMAND="killall Finder"
scan() { hot Finder && item_cmd; }
run_cmd() { killall Finder; }
. "${CLEANSH_LIB:-${0%/*}/../lib}/task.sh"
