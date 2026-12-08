#!/bin/bash
TITLE="Homebrew: unneeded dependencies"
SECTION=installs
RISK_NOTE="also uninstalls a package that came as a dependency but you use directly"
COMMAND="brew uninstall <package> (like brew autoremove)"
# The item is a package name, not a path.
scan() {
  command -v brew >/dev/null || return 0
  local cellar name; cellar=$(brew --cellar)
  brew autoremove --dry-run 2>/dev/null | grep -v "^==>" | while IFS= read -r name; do
    [ -n "$name" ] && printf "item\t%s\t%s\t%s\t\n" "$(dir_kb "$cellar/$name")" "$RECOMMENDED" "$name"
  done
}
run_item() { brew uninstall --formula "$1"; }
. "${CLEANSH_LIB:-${0%/*}/../lib}/task.sh"
