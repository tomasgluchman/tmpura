#!/bin/bash
TITLE="VS Code cache"
OS=darwin; RECOMMENDED=yes
RISK_NOTE="VS Code starts slower once, reloads extension data and may download extension packages again; settings, installed extensions and open files are kept"
BLOCKED_BY="Visual Studio Code.app"; BLOCKED_NAME="VS Code"
# Extension versions VS Code marked for removal (.obsolete) and no longer lists as installed: it deletes
# them itself when it starts.
removed_extensions() {
  local d="$HOME/.vscode/extensions" n
  grep -oE '"[^"/]+":true' "$d/.obsolete" 2>/dev/null | cut -d'"' -f2 | while IFS= read -r n; do
    [ -d "$d/$n" ] && ! grep -qF "\"$n\"" "$d/extensions.json" && printf '%s\0' "$d/$n"
  done
}
scan() {
  { children "$HOME/Library/Application Support/Code/Cache"
    children "$HOME/Library/Application Support/Code/CachedData"
    children "$HOME/Library/Application Support/Code/CachedExtensionVSIXs"; } | sized
  removed_extensions | on_restart "old extension versions"
}
. "${TMPURA_LIB:-${0%/*}/../lib}/task.sh"
