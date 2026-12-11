#!/bin/bash
TITLE="Restart Bluetooth (sudo)"
SECTION=services; OS=darwin; RECOMMENDED=no
RISK_NOTE="briefly disconnects mouse, keyboard and headphones; needs root: without passwordless sudo the report lists the command to run yourself"
COMMAND="sudo pkill bluetoothd"
scan() { hot bluetoothd || return 0; item_cmd; }
run_cmd() { needs_sudo "Bluetooth mouse, keyboard and headphones disconnect for a few seconds: have a wired keyboard or trackpad at hand" pkill bluetoothd; }
. "${TMPURA_LIB:-${0%/*}/../lib}/task.sh"
