#!/bin/bash
TITLE="Homebrew: old versions and downloads"
SECTION=installs; RECOMMENDED=yes
COMMAND="brew cleanup --prune=30"
RISK_NOTE="old versions are gone for good; options, when offered: all downloads (reinstalls download again), an unneeded dependency (gone also if you use it directly)"
# Formulae installed only as a dependency that nothing needs now.
unneeded() { brew autoremove --dry-run 2>/dev/null | grep -v "^==>" | grep .; }
# One option per unneeded formula: a plan then names exactly the formulae the user approved.
scan() {
  command -v brew >/dev/null || return 0
  item_cmd
  option_cmd all "also all downloads and every old version (brew cleanup --prune=all -s)"
  local cellar name
  cellar=$(brew --cellar)
  unneeded | while IFS= read -r name; do
    option_cmd "uninstall:$name" "also uninstall $name, a dependency nothing needs now (brew uninstall)" "$(dir_kb "$cellar/$name")"
  done
}
# Uninstalls one approved formula, only if it is still unneeded and no installed formula uses it.
uninstall_unneeded() {
  local users
  unneeded | grep -qxF -- "$1" || skip_item "no longer an unneeded dependency"
  users=$(brew uses --installed "$1" 2>/dev/null)
  [ -z "$users" ] || skip_item "needed by $(echo $users), which is installed; offered again once that one is uninstalled"
  brew uninstall --formula "$1"
}
run_cmd() {
  case "${1:-}" in
    "") brew cleanup --prune=30 ;;
    all) brew cleanup --prune=all -s ;;
    uninstall:?*) uninstall_unneeded "${1#uninstall:}" ;;
    *) echo "unknown option: $1"; return 1 ;;
  esac
}
. "${TMPURA_LIB:-${0%/*}/../lib}/task.sh"
