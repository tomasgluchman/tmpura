#!/bin/bash
TITLE="Old claude and cursor-agent versions (keeps active and newest)"
SECTION=installs; RECOMMENDED=yes
scan() {
  local tool dir link p newest
  for tool in claude cursor-agent; do
    dir="$HOME/.local/share/$tool/versions"
    link=$(readlink "$HOME/.local/bin/$tool" 2>/dev/null) || continue
    newest=""
    for p in "$dir"/*; do
      [ -e "$p" ] || continue
      if [ -z "$newest" ] || [ "$p" -nt "$newest" ]; then newest=$p; fi
    done
    for p in "$dir"/*; do
      [ -e "$p" ] && [ "$p" != "$newest" ] || continue
      case "$link/" in *"/${p##*/}/"*) ;; *) printf "%s\0" "$p" ;; esac
    done
  done | sized
}
# Checked again before deleting: the tool may have switched to this version since the scan.
run_item() {
  local tool=${1%/versions/*}; tool=${tool##*/}
  case "$(readlink "$HOME/.local/bin/$tool" 2>/dev/null)/" in *"/${1##*/}/"*) echo "now the active version"; return 1 ;; esac
  safe_rm "$1"
}
. "${CLEANSH_LIB:-${0%/*}/../lib}/task.sh"
