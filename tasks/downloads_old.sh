#!/bin/bash
TITLE="Downloads: installers after 7 days, other items after 90 days → Trash"
SECTION=files; OS=darwin
RISK_NOTE="age counts from when an item arrived or last changed; everything can be restored from the Trash"
# An item is old when it, and everything in it, was neither changed (mtime) nor put here (ctime) for that long.
# mtime alone is not enough: a file unpacked today keeps the date it had in the archive.
old() { # <path> <days>
  local recent
  recent=$(find "$1" ! -name .DS_Store \( -mtime "-$2" -o -ctime "-$2" \) -print -quit 2>/dev/null) && [ -z "$recent" ]
}
scan() {
  readable "$HOME/Downloads" || return 0
  local p days
  children "$HOME/Downloads" | while IFS= read -r -d '' p; do
    case "${p##*/}" in
      .*) continue ;;
      *.[dD][mM][gG]|*.[pP][kK][gG]|*.[iI][sS][oO]) days=7 ;;
      *) days=90 ;;
    esac
    old "$p" "$days" && printf '%s\0' "$p"
  done | sized
}
run_item() { to_trash "$1"; }
. "${TMPURA_LIB:-${0%/*}/../lib}/task.sh"
