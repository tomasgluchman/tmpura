#!/bin/bash
TITLE="Restart the Dock"
SECTION=services; OS=darwin; RECOMMENDED=yes
RISK_NOTE="the Dock and Mission Control blink"
COMMAND="killall Dock"
scan() { hot Dock || return 0; item_cmd; }
run_cmd() { killall Dock; }
. "${TMPURA_LIB:-${0%/*}/../lib}/task.sh"
