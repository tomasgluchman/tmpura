#!/bin/bash
TITLE="Codex: downloaded runtimes"
SECTION=installs; RECOMMENDED=yes; REFILLS=yes
RISK_NOTE="skipped while Codex runs: it loads its document tools (Node, Python, LibreOffice) from here when needed; Codex downloads them again"
# A running Codex (CLI, app, VS Code extension) keeps nothing here open, so every runtime counts as in use
# while it runs. The pattern matches the codex binaries and the Codex app, not this script (codex_runtimes.sh).
BLOCKED_BY="(^|/)[Cc]odex( |$)"; BLOCKED_NAME=Codex; BLOCKED_ALL=yes
scan() { children "$HOME/.cache/codex-runtimes" | sized; }
. "${TMPURA_LIB:-${0%/*}/../lib}/task.sh"
