#!/bin/bash
TITLE="Restart audio (sudo)"
SECTION=services; OS=darwin; RECOMMENDED=no
RISK_NOTE="interrupts all sound, calls included, for a few seconds; needs root: without passwordless sudo the report lists the command to run yourself"
COMMAND="sudo killall coreaudiod"
scan() { hot coreaudiod || return 0; item_cmd; }
run_cmd() { needs_sudo "all sound, calls included, cuts out for a few seconds" killall coreaudiod; }
. "${TMPURA_LIB:-${0%/*}/../lib}/task.sh"
