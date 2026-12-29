#!/bin/bash
TITLE="Homebrew: old versions and downloads"
SECTION=installs; RECOMMENDED=yes
COMMAND="brew cleanup --prune=30"
RISK_NOTE="old versions are gone for good; options, when offered: all downloads (reinstalls download again), an unneeded dependency (gone also if you use it directly)"
# Formulae installed only as a dependency that nothing needs now.
unneeded() { brew autoremove --dry-run 2>/dev/null | grep -v "^==>" | grep .; }
# What brew says a cleanup would free, in kB: 0 when there is nothing to clean, "-" when it does not say.
would_free() { # <brew cleanup options>...
  local out
  out=$(brew cleanup --dry-run "$@" 2>/dev/null) || { echo -; return; }
  printf '%s\n' "$out" | awk '
    /would free approximately/ {
      for (i = 1; i <= NF; i++) if ($i ~ /^[0-9.]+[KMGT]?B$/) {
        n = $i + 0; u = $i; gsub(/[0-9.]/, "", u)
        kb = n * (u == "TB" ? 1e12 : u == "GB" ? 1e9 : u == "MB" ? 1e6 : u == "KB" ? 1e3 : 1) / 1024
      }
    }
    /[^ ]/ {any = 1}
    END {if (kb > 0) printf "%d\n", (kb < 1 ? 1 : kb); else print any ? "-" : 0}'
}
# One option per unneeded formula: a plan then names exactly the formulae the user approved.
scan() {
  command -v brew >/dev/null || return 0
  local cellar name kb all
  kb=$(would_free --prune=30)
  all=$(would_free --prune=all -s)
  item_cmd "$kb"
  # The option cleans what the item above does too: offered only when it frees more.
  case "$kb$all" in *-*) ;; *) [ "$all" -gt "$kb" ] || all=0 ;; esac
  option_cmd all "also all downloads and every old version, basic cleanup included (brew cleanup --prune=all -s)" "$all" yes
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
