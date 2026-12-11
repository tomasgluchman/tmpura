#!/bin/bash
TITLE="pip: whole cache"
RECOMMENDED=yes
RISK_NOTE="packages are downloaded again on next install"
COMMAND="pip3 cache purge"
scan() { command -v pip3 >/dev/null || return 0; item_cmd "$(dir_kb "$(pip3 cache dir 2>/dev/null)")"; }
run_cmd() { pip3 cache purge; }
. "${TMPURA_LIB:-${0%/*}/../lib}/task.sh"
