#!/bin/bash
TITLE="Codex: downloaded runtimes"
SECTION=installs; RECOMMENDED=yes
RISK_NOTE="Codex downloads them again when needed"
BLOCKED_BY="[Cc]odex"; BLOCKED_NAME=Codex
scan() { children "$HOME/.cache/codex-runtimes" | sized; }
. "${TMPURA_LIB:-${0%/*}/../lib}/task.sh"
