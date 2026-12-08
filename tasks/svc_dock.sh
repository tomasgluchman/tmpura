#!/bin/bash
TITLE="Restart the Dock"
SECTION=services; OS=darwin; RECOMMENDED=yes
RISK_NOTE="the Dock and Mission Control blink"
COMMAND="killall Dock"
scan() { hot Dock && item_cmd; }
run_cmd() { killall Dock; }
. "${CLEANSH_LIB:-${0%/*}/../lib}/task.sh"
