#!/bin/bash
TITLE="Test browsers: old Playwright, Puppeteer and Cypress versions"
SECTION=installs; OS=darwin; RECOMMENDED=yes
RISK_NOTE="a project that still needs an old version downloads it again (npx playwright install, npx puppeteer browsers install, npx cypress install); its tests fail until then"
BLOCKED_BY="/(ms-playwright|\.cache/puppeteer|Caches/Cypress)/"; BLOCKED_NAME="a running test"
PLAYWRIGHT="$HOME/Library/Caches/ms-playwright"
PUPPETEER="$HOME/.cache/puppeteer"
CYPRESS="$HOME/Library/Caches/Cypress"
# Names on stdin, one per line → all but the one with the highest version.
all_but_newest() { sort -u -t. -k1,1n -k2,2n -k3,3n -k4,4n | sed '$d'; }
# Playwright records every install in .links, one file with the path of its package; the browsers.json there
# lists the revisions it needs. True if an installed Playwright needs this revision.
playwright_needs() { # <revision>
  local link package
  for link in "$PLAYWRIGHT/.links/"*; do
    [ -f "$link" ] || continue
    package=$(cat "$link")
    grep -qF "\"$1\"" "$package/browsers.json" 2>/dev/null && return 0
  done
  return 1
}
scan() {
  local kind dir v name
  # Only browser folders: ms-playwright also holds profiles (mcp-chrome-…) with sign-ins.
  for kind in chromium chromium_headless_shell chromium_tip_of_tree chromium_tip_of_tree_headless_shell firefox firefox_beta webkit ffmpeg; do
    for dir in "$PLAYWRIGHT/$kind-"[0-9]*; do [ -d "$dir" ] && printf '%s\n' "${dir##*-}"; done | grep -xE '[0-9]+' | all_but_newest |
      while IFS= read -r v; do
        playwright_needs "$v" || member_path "$PLAYWRIGHT/$kind-$v" "Playwright: $kind $v" yes "no installed Playwright needs it"
      done
  done
  # ~/.cache/puppeteer/<browser>/<platform>-<version>
  for dir in "$PUPPETEER/"*/; do
    [ -d "$dir" ] || continue
    dir=${dir%/}
    for name in "$dir"/*-[0-9]*; do [ -d "$name" ] && printf '%s\n' "${name##*-}"; done | all_but_newest |
      while IFS= read -r v; do
        for name in "$dir"/*-"$v"; do member_path "$name" "Puppeteer: ${dir##*/} $v" yes "a newer version is installed"; done
      done
  done
  for dir in "$CYPRESS/"[0-9]*; do [ -d "$dir" ] && printf '%s\n' "${dir##*/}"; done | all_but_newest |
    while IFS= read -r v; do member_path "$CYPRESS/$v" "Cypress $v" yes "a newer version is installed"; done
  return 0
}
. "${TMPURA_LIB:-${0%/*}/../lib}/task.sh"
