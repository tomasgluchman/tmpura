# lib/task.sh — shared base for task scripts (tasks/*.sh and the user's task folder, tmpura -h).
#
# A task sets these variables and functions, then sources this file:
#   TITLE         display name
#   SECTION       caches | installs | files | services (default caches)
#   RECOMMENDED   yes = harmless to delete (caches, temp files, old versions), no = review first (default no)
#   RISK_NOTE     what can go wrong
#   COMMAND       command shown to the user (optional)
#   REFILLS       yes = the space is taken again as the app or tool is used (a cache), no = it stays free (old
#                 versions, leftovers). Default yes in the section caches, else no. For one member of a
#                 task: `REFILLS=no member_cmd …`
#   OS            platforms the task runs on, as in Node's process.platform: "darwin", "darwin linux" (default: all)
#   BLOCKED_BY    `pgrep -f` pattern of an app; items it has open are never touched (optional)
#   BLOCKED_NAME  display name of that app
#   BLOCKED_ALL   yes = while that app runs, every item counts as in use, not only the files it has open:
#                 for apps that load files on demand. The pattern must not match the task script itself.
#   TIMEOUT       run time limit in seconds (default 900)
#   scan()        prints items with `sized`, `item_cmd` or `option_cmd`; exit code 0, also when the
#                 tool is missing (`command -v x >/dev/null || return 0`), anything else is a scan error
#                 For what the BLOCKED_BY app removes itself when it starts, pipe the paths into `on_restart`.
#                 `readable <folder> || return 0` first when macOS may block the folder: it reports "no access".
#                 `has <tool> || return 0` instead of command -v for tools Apple ships as a stub (pip3, python3).
#   run_cmd()     runs the command behind item "@" (item_cmd), or "@@<name>" (member_cmd) or "@<name>"
#                 (option_cmd) with <name> as $1
#   run_item()    handles one item (default: "@…" → run_cmd, otherwise safe_rm)
#   needs_sudo    run_cmd helper for commands that need root (see below)
#   RUN_STATE     a file run_item can use to remember something for the next items of the same run (it runs in a
#                 subshell, so its variables are lost); empty at the start of a run
#   skip_item     run_item/run_cmd helper: ends the item as skipped, not failed (see below)
#
# Protocol, tab-separated lines:
#   <task> meta  → <key>\t<value>
#   <task> scan  → item\t<kB|->\t<yes|no|manual>\t<id>\t<in use by>[\t<label>[\t<detail>[\t<yes|no>[\t<yes|no>]]]] · note\t<text>
#                  (the last two fields: REFILLS of this item; its size includes that of item "@")
#                · restart\t<kB>\t<exact|rough>\t<text> (printed by on_restart) · denied\t<path> (printed by readable)
#   <task> run   ← item ids separated by NUL on stdin
#                → start\t<id> · ok\t<id> · err\t<id>\t<text> · skip\t<id>\t<reason>
#                  (skip: the item is in use, or run_item ended it with skip_item)
#                  · log\t<text> · sudo\t<command>\t<warning>
#
# Safety around the run (done by tmpura, not by the task):
#   - Path identity: the scan records each path's inode. Right before a path goes to `run`, tmpura
#     checks it again; a path that is gone or was replaced by another file or folder is skipped
#     ("changed since scan"). A path whose content changed (a cache that grew) is the same item.
#   - Plans: a dry run writes a plan of the items it would clean. `tmpura clean --plan <id>` cleans
#     only those items, and skips one that is missing, has another inode or is in use now.
#     A command item has no inode: it acts on what exists when it runs. A command over targets the
#     scan found (packages, versions) needs one item per target, so the plan names each one.

set -u
PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$HOME/.bun/bin"
export HOMEBREW_NO_AUTO_UPDATE=1
# brew cleanup and brew uninstall would otherwise also uninstall dependencies nobody selected.
export HOMEBREW_NO_AUTOREMOVE=1
: "${SECTION:=caches}" "${RECOMMENDED:=no}" "${RISK_NOTE:=}" "${COMMAND:=}" "${OS:=}"
: "${REFILLS:=$([ "$SECTION" = caches ] && echo yes || echo no)}"
: "${BLOCKED_BY:=}" "${BLOCKED_NAME:=$BLOCKED_BY}" "${BLOCKED_ALL:=no}" "${TIMEOUT:=900}"

# ---------- helpers for tasks ----------

children() { find "$1" -mindepth 1 -maxdepth 1 -print0 2>/dev/null; }
# Size of folders and files together, in kB. When part of them cannot be read, the size is only a minimum: the next
# item_cmd, member_cmd or option_cmd then says so and is not recommended. So measure right before the item's line.
dir_kb() { # <path>...
  local out; out=$(du -sk "$@" 2>&1)
  [ -n "$PARTLY_FLAG" ] && printf '%s\n' "$out" | grep -qE "^du: .*($UNREADABLE)" && echo partly >"$PARTLY_FLAG"
  printf '%s\n' "$out" | awk -F '\t' '$1 ~ /^[0-9]+$/ {s += $1} END {print s + 0}'
}
note() { printf 'note\t%s\n' "$*"; }

# True when the folder is there and can be listed. macOS privacy protection (Downloads, Desktop, Documents, the
# Trash, …) makes a blocked folder look empty to find and du: report it instead of finding nothing.
# Call it on its own, not in a pipe: it prints a protocol line.
readable() { # <folder>
  [ -d "$1" ] || return 1
  ls "$1" >/dev/null 2>&1 && return 0
  printf 'denied\t%s\n' "$1"
  return 1
}

# command -v, but false for Apple's stubs in /usr/bin (pip3, python3, …) while no developer tools are installed:
# running one would open the "install the command line developer tools" window.
has() { # <tool>
  local path
  path=$(command -v "$1") || return 1
  case "$path" in /usr/bin/*) ! command -v xcode-select >/dev/null || xcode-select -p >/dev/null 2>&1 ;; esac
}

# du's messages about files it may not read (not about files that vanished meanwhile).
UNREADABLE='Operation not permitted|Permission denied'
PARTLY="part of it cannot be read, so the size is a minimum and cleaning it can fail"
# dir_kb runs in a subshell, so it tells the next command item through this file (set during a scan).
PARTLY_FLAG="" RUN_STATE=""

# For command items: takes over what dir_kb found out. Changes kb, rec and detail of its caller; false when the
# size is 0, so there is nothing to clean.
measured() {
  if [ -n "$PARTLY_FLAG" ] && [ -s "$PARTLY_FLAG" ]; then
    : >"$PARTLY_FLAG"
    [ "$kb" = 0 ] && kb=- # nothing of it could be read: unknown, not empty
    [ "$rec" = yes ] && rec=no
    detail="${detail:+$detail; }$PARTLY"
  fi
  [ "$kb" != 0 ]
}

trap 'rm -f ${OPEN_FILE:+"$OPEN_FILE"} ${PARTLY_FLAG:+"$PARTLY_FLAG"} ${RUN_STATE:+"$RUN_STATE"}' EXIT

# Files the BLOCKED_BY app has open go to $OPEN_LIST, one per line; "*" when they can't be listed
# (everything then counts as in use). Empty $OPEN_LIST = the app isn't running. Called again before
# each item of a run, so an app started or a file opened meanwhile is respected.
OPEN_LIST="" OPEN_FILE=""
list_open_files() {
  [ -n "$BLOCKED_BY" ] || return 0
  local pids rc
  pids=$(pgrep -f "$BLOCKED_BY" 2>/dev/null); rc=$?
  OPEN_LIST=""
  [ $rc -eq 1 ] && return 0
  if [ -z "$OPEN_FILE" ]; then
    OPEN_FILE=$(mktemp "${TMPDIR:-/tmp}/tmpura.XXXXXX") || exit 1
  fi
  OPEN_LIST=$OPEN_FILE
  : >"$OPEN_LIST"
  if [ "$BLOCKED_ALL" = yes ]; then echo '*' >"$OPEN_LIST"; return 0; fi
  [ $rc -eq 0 ] && lsof -Fn -p "$(echo $pids | tr ' ' ,)" 2>/dev/null | sed -n 's/^n//p' >"$OPEN_LIST"
  [ -s "$OPEN_LIST" ] || echo '*' >"$OPEN_LIST"
}

# The item is a command ("@…") or a path the app has open (the path itself or anything below it).
# lsof may print /private/var for /var, so the path is matched anywhere in the line.
in_use() {
  [ -n "$OPEN_LIST" ] || return 1
  [ "${1:0:1}" = @ ] || grep -qxF '*' "$OPEN_LIST" || grep -qxF -- "$1" "$OPEN_LIST" || grep -qF -- "$1/" "$OPEN_LIST"
}

# NUL-separated paths on stdin → advice to restart the BLOCKED_BY app, with their size; nothing when the
# app is not running or there are none. For files the app itself deletes at its next start: tmpura does
# not touch them. rough: the app may delete only some of them, the size is then shown with "~".
on_restart() { # <what goes away> [rough]
  local kb
  kb=$(xargs -0 du -sk 2>/dev/null | awk '{s += $1} END {print s + 0}')
  [ -n "$OPEN_LIST" ] && [ "$kb" -gt 0 ] || return 0
  printf 'restart\t%s\t%s\t%s\n' "$kb" "${2:-exact}" "$1"
}

# NUL-separated paths on stdin → item lines with size. Paths with a tab, newline or carriage return
# are skipped: the protocol is line based and a cut path could point elsewhere. An item that is partly
# unreadable is never recommended, and says why.
sized() { # [yes|no] — recommended
  local p kb use errors rec
  errors=$(mktemp "${TMPDIR:-/tmp}/tmpura.XXXXXX") || return 1
  while IFS= read -r -d '' p; do
    case "$p" in *$'\n'*|*$'\t'*|*$'\r'*) continue ;; esac
    printf '%s\0' "$p"
  done | xargs -0 du -sk 2>"$errors" | while IFS=$'\t' read -r kb p; do
    use=""; in_use "$p" && use=$BLOCKED_NAME
    rec=${1:-$RECOMMENDED}
    # du names the file: "<path>: …" or "<path>/…" (GNU: "'<path>': …")
    if [ -s "$errors" ] && grep -E "$UNREADABLE" "$errors" | grep -qF -e "$p/" -e "$p:" -e "$p'"; then
      printf 'item\t%s\tno\t%s\t%s\t\t%s\n' "$kb" "$p" "$use" "$PARTLY"
    else
      printf 'item\t%s\t%s\t%s\t%s\n' "$kb" "$rec" "$p" "$use"
    fi
  done
  rm -f "$errors"
}

# Item run by run_cmd. Size 0 means there is nothing to do.
item_cmd() { # [kB]
  local kb=${1:--} rec=$RECOMMENDED detail="" use=""
  measured || return 0
  in_use @ && use=$BLOCKED_NAME
  printf 'item\t%s\t%s\t@\t%s\t\t%s\n' "$kb" "$rec" "$use" "$detail"
}

# One line of text for a label or detail.
line() { printf '%s' "$*" | tr '\t\r\n' '   '; }

# For a task that groups several things: each is an item of its own, listed inside the task (Enter) and
# selected with it. yes = recommended, no = review, manual = gone for good or slow to get back: no level
# selects it, the user picks it by hand. detail: why it may be safe to clean and what is lost.
# in use by: names what uses it now; run_cmd and run_item must check that again.
member_cmd() { # <name> <label> <kB|-> <yes|no|manual> [detail] [in use by] — runs run_cmd <name>
  local kb=$3 rec=$4 detail=${5:-} use=${6:-}
  measured || return 0
  [ -z "$use" ] && in_use @ && use=$BLOCKED_NAME
  printf 'item\t%s\t%s\t@@%s\t%s\t%s\t%s\t%s\n' "$kb" "$rec" "$1" "$use" "$(line "$2")" "$(line "$detail")" "$REFILLS"
}
member_path() { # <path> <label> <yes|no|manual> [detail] [in use by]
  local use=${5:-} rec=$3 detail=${4:-} out
  case "$1" in *$'\n'*|*$'\t'*|*$'\r'*) return 0 ;; esac
  [ -e "$1" ] || return 0
  [ -z "$use" ] && in_use "$1" && use=$BLOCKED_NAME
  out=$(du -sk "$1" 2>&1) # the total is the last line, after any messages
  if printf '%s\n' "$out" | grep -qE "^du: .*($UNREADABLE)"; then
    [ "$rec" = yes ] && rec=no
    detail="${detail:+$detail; }$PARTLY"
  fi
  out=$(printf '%s\n' "$out" | tail -1 | cut -f1)
  case "$out" in ''|*[!0-9]*) out=- ;; esac
  printf 'item\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$out" "$rec" "$1" "$use" "$(line "$2")" "$(line "$detail")" "$REFILLS"
}

# Optional extra command, shown under the task as "also: <label>" and never selected by the recommended
# level: something you want only sometimes (a deeper clean, a forced one). Runs run_cmd <name>.
# yes as the last argument: it also cleans what the task's own item (item_cmd) does and its size includes that
# item's, so a total with both selected counts it once.
option_cmd() { # <name> <label> [kB] [yes|no]
  local kb=${3:--} rec=no detail="" use=""
  measured || return 0
  in_use @ && use=$BLOCKED_NAME
  printf 'item\t%s\t%s\t@%s\t%s\t%s\t%s\t%s\t%s\n' "$kb" "$rec" "$1" "$use" "$2" "$detail" "$REFILLS" "${4:-no}"
}

# Chrome's copies of itself in the per-user /var/folders/…/X (see tasks/chrome_clones.sh); empty if unknown.
CHROME_CLONES=$(getconf DARWIN_USER_TEMP_DIR 2>/dev/null)
case "$CHROME_CLONES" in
  /var/folders/?*/T/) CHROME_CLONES="${CHROME_CLONES%/T/}/X/com.google.Chrome.code_sign_clone" ;;
  *) CHROME_CLONES="" ;;
esac

# Physical paths (symlinks resolved) of the places safe_rm may delete in.
HOME_REAL=$(cd -P -- "$HOME" 2>/dev/null && pwd -P)
CLONES_REAL=""; [ -n "$CHROME_CLONES" ] && CLONES_REAL=$(cd -P -- "$CHROME_CLONES" 2>/dev/null && pwd -P)

# The only way to delete. Deletes only items at least two levels below $HOME or Chrome copies, never a
# symlink. The parent folder is resolved too: a symlinked folder on the way (e.g. ~/.cache pointing to
# another disk) would otherwise lead the deletion outside $HOME.
safe_rm() {
  local parent
  case "$1" in
    */../*|*/..) echo "refused: $1"; return 1 ;;
    "$HOME"/?*/?*) ;;
    "$CHROME_CLONES"/code_sign_clone.?*) [ -n "$CHROME_CLONES" ] || { echo "refused: $1"; return 1; } ;;
    *) echo "refused (outside \$HOME): '$1'"; return 1 ;;
  esac
  if [ -L "$1" ]; then echo "refused (symlink): $1"; return 1; fi
  [ -e "$1" ] || return 0
  parent=$(cd -P -- "${1%/*}" 2>/dev/null && pwd -P) || { echo "refused (cannot resolve the folder): $1"; return 1; }
  case "$parent/" in
    "$HOME_REAL"/?*/) [ -n "$HOME_REAL" ] || { echo "refused: $1"; return 1; } ;;
    "$CLONES_REAL"/) [ -n "$CLONES_REAL" ] || { echo "refused: $1"; return 1; } ;;
    *) echo "refused (a symlinked folder leads outside \$HOME, to $parent): $1"; return 1 ;;
  esac
  rm -rf -- "$1"
}

# For run_cmd: runs a command as root if sudo needs no password (sudo -n), else prints the command for the
# user to run in a terminal and fails. tmpura never asks for a password.
needs_sudo() { # <warning> <command>...
  local warning=$1; shift
  sudo -n "$@" 2>/dev/null && return 0
  printf 'sudo\t%s\t%s\n' "sudo $*" "$warning" >&3
  echo "needs sudo: run it yourself (see the report)"
  return 1
}

# For run_item and run_cmd: ends the item as skipped, with the reason, instead of failed (e.g. its
# target changed since the scan). run_item runs in a subshell, so the exit ends only this item.
SKIP_RC=200
skip_item() { echo "$*"; exit $SKIP_RC; }

# Move to the Trash via Finder (can be undone with Put Back).
to_trash() {
  osascript -e 'on run argv' \
    -e 'tell application "Finder" to delete (POSIX file (item 1 of argv) as alias)' \
    -e 'end run' "$1" >/dev/null
}

# True if one of the processes uses over 80 % CPU (ps reports a moving average). LC_ALL=C: some languages write
# 9,5, which awk would compare as text and find larger than 80.
hot() { # <process>...
  local p list; list=$(LC_ALL=C ps -Aceo pcpu=,comm= 2>/dev/null | awk '$1 > 80 {sub(/^ *[0-9.]+ +/, ""); print}')
  for p in "$@"; do printf '%s\n' "$list" | grep -qx "$p" && return 0; done
  return 1
}

declare -F run_item >/dev/null || run_item() { if [ "${1:0:1}" = @ ]; then set -- "${1#@}"; run_cmd "${1#@}"; else safe_rm "$1"; fi; }

# ---------- protocol ----------

case "${1:-}" in
  meta)
    printf '%s\t%s\n' title "$TITLE" section "$SECTION" recommended "$RECOMMENDED" riskNote "$RISK_NOTE" \
      command "$COMMAND" os "$OS" blockedBy "$BLOCKED_BY" blockedName "$BLOCKED_NAME" refills "$REFILLS" timeout "$TIMEOUT"
    ;;
  scan)
    PARTLY_FLAG=$(mktemp "${TMPDIR:-/tmp}/tmpura.XXXXXX") || exit 1
    list_open_files
    scan # its exit code is the scan's result: non-zero is a scan error
    ;;
  run)
    RUN_STATE=$(mktemp "${TMPDIR:-/tmp}/tmpura.XXXXXX") || exit 1
    exec 3>&1 # needs_sudo reports through fd 3; stdout of run_item is captured
    while IFS= read -r -d '' id; do
      list_open_files
      if in_use "$id"; then printf 'skip\t%s\tin use by %s\n' "$id" "$BLOCKED_NAME"; continue; fi
      printf 'start\t%s\n' "$id"
      # stdin carries the item ids: a command reading it would take them and stall the run
      out=$(run_item "$id" 2>&1 </dev/null); rc=$?
      # On failure the last output line goes to err, the rest to log.
      [ $rc -ne 0 ] && log=$(printf '%s\n' "$out" | sed '$d') || log=$out
      [ -n "$log" ] && printf '%s\n' "$log" | awk '{print "log\t" $0}'
      if [ $rc -eq 0 ]; then printf 'ok\t%s\n' "$id"
      elif [ $rc -eq $SKIP_RC ]; then printf 'skip\t%s\t%s\n' "$id" "$(printf '%s' "$out" | tail -1)"
      else printf 'err\t%s\t%s\n' "$id" "$(printf '%s' "${out:-exit code $rc}" | tail -1)"; fi
    done
    ;;
  *) echo "usage: $0 meta|scan|run" >&2; exit 2 ;;
esac
