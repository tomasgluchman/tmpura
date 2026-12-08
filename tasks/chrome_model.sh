#!/bin/bash
TITLE="Chrome: on-device AI model (OptGuideOnDeviceModel)"
SECTION=installs; OS=darwin
RISK_NOTE="Chrome on-device AI features stop working until the model is downloaded again"
BLOCKED_BY="Google Chrome.app"; BLOCKED_NAME=Chrome
scan() { children "$HOME/Library/Application Support/Google/Chrome/OptGuideOnDeviceModel" | sized; }
. "${CLEANSH_LIB:-${0%/*}/../lib}/task.sh"
