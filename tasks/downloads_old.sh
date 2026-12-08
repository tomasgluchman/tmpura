#!/bin/bash
TITLE="Downloads: installers and items older than 90 days → Trash"
SECTION=files; OS=darwin
RISK_NOTE="age is the last modification date; everything can be restored from the Trash"
scan() {
  find "$HOME/Downloads" -mindepth 1 -maxdepth 1 ! -name ".*" \
    \( -name "*.dmg" -o -name "*.pkg" -o -name "*.iso" -o -mtime +90 \) -print0 2>/dev/null | sized
}
run_item() { to_trash "$1"; }
. "${CLEANSH_LIB:-${0%/*}/../lib}/task.sh"
