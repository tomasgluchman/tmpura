#!/bin/bash
TITLE="Restart iMessage / FaceTime services"
SECTION=services; OS=darwin; RECOMMENDED=no
RISK_NOTE="drops a running FaceTime call"
COMMAND="killall identityservicesd imagent"
scan() { hot identityservicesd imagent || return 0; item_cmd; }
run_cmd() { killall identityservicesd imagent; }
. "${TMPURA_LIB:-${0%/*}/../lib}/task.sh"
