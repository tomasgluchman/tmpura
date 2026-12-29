#!/bin/bash
TITLE="Xcode: build data, old device support, unavailable simulators"
SECTION=installs; OS=darwin; RECOMMENDED=yes
RISK_NOTE="the next build of each project is slower, and connecting a device with an older system copies its files again; archives are never offered"
# Xcode uses these folders without keeping files open, so nothing is touched while it runs.
BLOCKED_BY="Xcode.app/Contents/MacOS/Xcode"; BLOCKED_NAME=Xcode; BLOCKED_ALL=yes
DEV="$HOME/Library/Developer"
# simctl of the selected Xcode, called directly: the xcrun shim opens an install dialog when there is none.
simctl() { "$(xcode-select -p 2>/dev/null)/usr/bin/simctl" "$@" 2>/dev/null; }
# Folders of the simulators whose system is no longer installed.
unavailable() {
  simctl list devices unavailable | grep unavailable | grep -oE '\([0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}\)' | tr -d '()'
}
scan() {
  local p d kb=0 ids id
  children "$DEV/Xcode/DerivedData" | while IFS= read -r -d '' p; do
    REFILLS=yes member_path "$p" "Build data: ${p##*/}" yes
  done
  # Per platform (iOS, watchOS, …), all but the newest one.
  for d in "$DEV/Xcode/"*" DeviceSupport"; do
    [ -d "$d" ] || continue
    ls -1t "$d" | tail -n +2 | while IFS= read -r p; do
      member_path "$d/$p" "${d##*/}: $p" yes "Xcode copies it again when you connect a device with this system"
    done
  done
  ids=$(unavailable)
  [ -n "$ids" ] || return 0
  for id in $ids; do kb=$((kb + $(dir_kb "$DEV/CoreSimulator/Devices/$id"))); done
  member_cmd simulators "$(printf '%s\n' "$ids" | grep -c .) unavailable simulator(s) (simctl delete unavailable)" "$kb" yes "their system version is no longer installed, so they cannot start; the apps and data in them are lost"
}
run_cmd() {
  case "${1:-}" in
    simulators) simctl delete unavailable ;;
    *) echo "unknown item: ${1:-}"; return 1 ;;
  esac
}
. "${TMPURA_LIB:-${0%/*}/../lib}/task.sh"
