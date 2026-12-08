#!/bin/bash
TITLE="Restart the menu bar and Control Center"
SECTION=services; OS=darwin; RECOMMENDED=yes
RISK_NOTE="the menu bar blinks"
COMMAND="killall SystemUIServer ControlCenter"
scan() { hot SystemUIServer ControlCenter && item_cmd; }
run_cmd() { killall SystemUIServer ControlCenter; }
. "${CLEANSH_LIB:-${0%/*}/../lib}/task.sh"
