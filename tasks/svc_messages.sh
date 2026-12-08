#!/bin/bash
TITLE="Restart iMessage / FaceTime services"
SECTION=services; OS=darwin; RECOMMENDED=no
RISK_NOTE="drops a running FaceTime call"
COMMAND="killall identityservicesd imagent"
scan() { hot identityservicesd imagent && item_cmd; }
run_cmd() { killall identityservicesd imagent; }
. "${CLEANSH_LIB:-${0%/*}/../lib}/task.sh"
