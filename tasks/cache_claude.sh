#!/bin/bash
TITLE="Claude app cache"
OS=darwin; RECOMMENDED=yes
RISK_NOTE="the Claude app starts slower and loads pages again; you stay signed in and conversations are kept"
BLOCKED_BY="Claude.app"; BLOCKED_NAME=Claude
# Whole folders: each Chromium cache keeps an index of its files, and Claude rebuilds a missing folder.
# A symlink (Cache -> Cache.noindex) is skipped: safe_rm refuses it, and its target is listed itself.
scan() {
  local d="$HOME/Library/Application Support/Claude" c
  for c in Cache Cache.noindex "Code Cache" GPUCache GPUPersistentCache GraphiteDawnCache DawnGraphiteCache DawnWebGPUCache; do
    [ ! -L "$d/$c" ] && [ -n "$(ls -A "$d/$c" 2>/dev/null)" ] && printf '%s\0' "$d/$c"
  done | sized
}
. "${TMPURA_LIB:-${0%/*}/../lib}/task.sh"
