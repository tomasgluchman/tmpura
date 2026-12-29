#!/bin/bash
TITLE="AI models: Ollama, Hugging Face, LM Studio, Chrome"
SECTION=installs; OS=darwin
RISK_NOTE="models are large and slow to download again, some may no longer be available, and one you made or tuned yourself is gone for good"
HUB="${HF_HUB_CACHE:-${HF_HOME:-$HOME/.cache/huggingface}/hub}"
CHROME="$HOME/Library/Application Support/Google/Chrome/OptGuideOnDeviceModel"
OLLAMA_API="http://127.0.0.1:11434/api"
# Ollama is asked through its server, only while it runs: the ollama command could start the app. The port
# must belong to an Ollama on this Mac: a tunnel or a container there would lead to other models.
local_ollama() { lsof -nP -iTCP:11434 -sTCP:LISTEN -Fc 2>/dev/null | grep -qi '^collama'; }
ollama_api() { curl -fs --noproxy '*' --max-time 5 "$OLLAMA_API/$1" 2>/dev/null; }
# {"models": […]} → "<name>\t<bytes>\t<modified, YYYY-MM-DD>\t<parameters and quantization>" per model.
ollama_models() { # tags | ps
  local json; local_ollama && json=$(ollama_api "$1") || return 1
  osascript -l JavaScript -e 'function run(a) {
    return (JSON.parse(a[0]).models || []).map(m => [m.name, m.size || 0, (m.modified_at || "").slice(0, 10),
      [(m.details || {}).parameter_size, (m.details || {}).quantization_level].filter(Boolean).join(" ")].join("\t")).join("\n")
  }' "$json"
}
loaded() { ollama_models ps | cut -f1 | grep -qxF -- "$1" && echo Ollama; }
# A program has a file of the folder open.
busy() { [ -n "$(lsof -t +D "$1" 2>/dev/null | head -1)" ] && echo "a running program"; }
changed() { date -r "$1" +%Y-%m-%d 2>/dev/null; }
scan() {
  local list name bytes day info p id kb
  if list=$(ollama_models tags); then
    printf '%s\n' "$list" | while IFS=$'\t' read -r name bytes day info; do
      [ -n "$name" ] && [ "$bytes" -ge 1024 ] || continue # a cloud model takes no space
      member_cmd "ollama:$name" "Ollama: $name${info:+ ($info)}" $((bytes / 1024)) manual \
        "downloaded or changed $day; back with: ollama pull $name, unless you made it yourself; parts shared with other models stay" "$(loaded "$name")"
    done
  else
    kb=$(dir_kb "$HOME/.ollama/models")
    [ "$kb" -lt 1024 ] || note "Ollama holds $((kb / 1024)) MB of models; start it and scan again to list them"
  fi
  for p in "$HUB"/models--* "$HUB"/datasets--*; do
    [ -d "$p" ] || continue
    id=${p##*/}; name=${id#*--}; name=${name//--//}
    case "$id" in datasets--*) id="dataset " ;; *) id="" ;; esac
    member_path "$p" "Hugging Face: $id$name" manual \
      "downloaded $(changed "$p"); programs download it again when they need it, if it is still published and you have access" "$(busy "$p")"
  done
  for p in "$HOME/.lmstudio/models"/*/* "$HOME/.cache/lm-studio/models"/*/*; do
    [ -d "$p" ] || continue
    name=${p#*/models/}
    member_path "$p" "LM Studio: $name" manual \
      "added $(changed "$p"); download it again in LM Studio, unless you added the file yourself" "$(busy "$p")"
  done
  if [ -n "$(ls -A "$CHROME" 2>/dev/null)" ]; then
    name=""; pgrep -f "Google Chrome.app" >/dev/null 2>&1 && name=$(busy "$CHROME") && name=Chrome
    REFILLS=yes member_path "$CHROME" "Chrome: built-in AI model" no "Chrome's own AI features stop until it downloads the model again" "$name"
  fi
  return 0
}
run_cmd() {
  local name=${1#ollama:}
  [ "$name" != "${1:-}" ] || { echo "unknown item: ${1:-}"; return 1; }
  local_ollama || skip_item "Ollama is not running"
  ollama_models tags | cut -f1 | grep -qxF -- "$name" || skip_item "no longer there"
  [ -z "$(loaded "$name")" ] || skip_item "in use by Ollama"
  OLLAMA_HOST=127.0.0.1:11434 ollama rm "$name"
}
run_item() {
  case "$1" in @*) set -- "${1#@}"; run_cmd "${1#@}"; return ;; esac
  [ -z "$(busy "$1")" ] || skip_item "in use by a running program"
  safe_rm "$1"
}
. "${TMPURA_LIB:-${0%/*}/../lib}/task.sh"
