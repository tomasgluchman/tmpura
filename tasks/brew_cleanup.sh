#!/bin/bash
TITLE="Homebrew: old versions and downloads"
SECTION=installs; RECOMMENDED=yes
COMMAND="brew cleanup --prune=30"
RISK_NOTE="options: all downloads (reinstalls download again); unneeded dependencies (also ones you use directly)"
scan() {
  command -v brew >/dev/null || return 0
  item_cmd
  option_cmd all "also all downloads and every old version (brew cleanup --prune=all -s)"
  local cellar names kb=0 name
  cellar=$(brew --cellar)
  names=$(brew autoremove --dry-run 2>/dev/null | grep -v "^==>" | grep .)
  [ -n "$names" ] || return 0
  while IFS= read -r name; do kb=$((kb + $(dir_kb "$cellar/$name"))); done <<<"$names"
  option_cmd autoremove "also uninstall unneeded dependencies: $(echo $names) (brew autoremove)" "$kb"
}
run_cmd() {
  case "${1:-}" in
    all) brew cleanup --prune=all -s ;;
    autoremove) brew autoremove ;;
    *) brew cleanup --prune=30 ;;
  esac
}
. "${CLEANSH_LIB:-${0%/*}/../lib}/task.sh"
