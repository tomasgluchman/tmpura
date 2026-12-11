#!/bin/bash
TITLE="Leftover Chrome copies (code_sign_clone in /var/folders)"
SECTION=installs; OS=darwin; RECOMMENDED=yes
RISK_NOTE="nothing you use: Chrome makes a new copy at its next start"
# Chrome copies itself to code_sign_clone at launch so it can update while running. After a crash
# or shutdown the copy stays. Deletes copies older than an hour that no process has open.
scan() {
  [ -n "$CHROME_CLONES" ] && [ -d "$CHROME_CLONES" ] || return 0
  local used p
  used=$(lsof -Fn +D "$CHROME_CLONES" 2>/dev/null | sed -n "s|.*/\(code_sign_clone\.[^/]*\).*|\1|p" | sort -u)
  if [ -z "$used" ] && pgrep -f "Google Chrome.app" >/dev/null 2>&1; then
    note "Chrome is running, but its copy in use cannot be determined; skipped"; return 0
  fi
  find "$CHROME_CLONES" -mindepth 1 -maxdepth 1 -name "code_sign_clone.?*" -mmin +60 -print0 2>/dev/null |
    while IFS= read -r -d '' p; do
      printf "%s\n" "$used" | grep -qxF "${p##*/}" || printf "%s\0" "$p"
    done | sized
}
# Checked again right before deleting: a copy Chrome opened since the scan stays.
run_item() {
  if lsof +D "$1" >/dev/null 2>&1; then echo "in use by Chrome"; return 1; fi
  safe_rm "$1"
}
. "${TMPURA_LIB:-${0%/*}/../lib}/task.sh"
