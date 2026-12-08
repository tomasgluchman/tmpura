#!/bin/bash
TITLE="Restart Handoff / AirDrop / Universal Clipboard services"
SECTION=services; OS=darwin; RECOMMENDED=no
RISK_NOTE="clears the clipboard: anything you copied and did not paste yet is lost; AirDrop transfers in progress break"
CONTINUITY="useractivityd sharingd rapportd pboard"
COMMAND="killall $CONTINUITY"
scan() { item_cmd; }
run_cmd() {
  local p rc=0
  for p in $CONTINUITY; do
    if [ "$p" = sharingd ] && [ -n "$(find "$HOME/Downloads" -maxdepth 1 -mmin -2 2>/dev/null | head -1)" ]; then
      echo "sharingd skipped: something just arrived in Downloads (possible AirDrop transfer)"
      continue
    fi
    if killall "$p" 2>&1; then echo "stopped $p"; else rc=1; fi
  done
  return $rc
}
. "${CLEANSH_LIB:-${0%/*}/../lib}/task.sh"
