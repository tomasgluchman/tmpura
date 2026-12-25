#!/bin/bash
TITLE="Docker: leftover and old unused images"
SECTION=installs; OS=darwin; RECOMMENDED=yes
COMMAND="docker image prune -f"
RISK_NOTE="untagged leftovers of builds and pulls; options, when offered: a tagged image no container uses (pulled again when needed, but one you built and did not push is gone for good)"
OLD_DAYS=30
# Only a Docker on this Mac: the current context or DOCKER_HOST can point to a server.
local_docker() {
  command -v docker >/dev/null || return 1
  local host=${DOCKER_HOST:-}
  [ -n "$host" ] || host=$(docker context inspect --format '{{.Endpoints.docker.Host}}' 2>/dev/null)
  case "$host" in unix://*) docker info >/dev/null 2>&1 ;; *) return 1 ;; esac
}
# The image was built, and last tagged here (pulled or built), more than OLD_DAYS ago. Docker does not
# record when an image was last used.
is_old() { # <image id>
  local newest
  newest=$(docker image inspect --format '{{json .Created}} {{json .Metadata.LastTagTime}}' "$1" 2>/dev/null |
    grep -oE '"[0-9]{4}-[0-9]{2}-[0-9]{2}T' | tr -d '"T' | sort | tail -1)
  [ -n "$newest" ] && [[ "$newest" < "$(date -v-${OLD_DAYS}d +%Y-%m-%d)" ]]
}
tags() { docker image inspect --format '{{range .RepoTags}}{{println .}}{{end}}' "$1" 2>/dev/null | grep .; }
# One option per image: a plan then names exactly the images the user approved. The size is what only this
# image uses; layers shared with other images stay until the last one is gone.
scan() {
  local_docker || return 0
  local dangling images id kb name count
  dangling=$(docker image ls --no-trunc -q --filter dangling=true) || return 1
  # "<id> <kB>" of the images no container uses, running or stopped
  images=$(docker system df -v --format '{{range .Images}}{{.ID}} {{.Containers}} {{.UniqueSize}}{{println}}{{end}}') || return 1
  images=$(printf '%s\n' "$images" | awk '$2 == "0" {
    n = $3 + 0; u = $3; gsub(/[0-9.]/, "", u)
    printf "%s %.0f\n", $1, n * (u == "TB" ? 1e12 : u == "GB" ? 1e9 : u == "MB" ? 1e6 : u == "kB" ? 1e3 : 1) / 1024}')
  if [ -n "$dangling" ]; then
    kb=$(printf '%s\n' "$images" | grep -F "$dangling" | awk '{s += $2} END {print s + 0}')
    if [ "$kb" -gt 0 ]; then item_cmd "$kb"; else item_cmd; fi
  fi
  [ -z "$images" ] || printf '%s\n' "$images" | while read -r id kb; do
    printf '%s\n' "$dangling" | grep -qxF "$id" && continue
    is_old "$id" || continue
    name=$(tags "$id" | head -1); count=$(tags "$id" | grep -c .)
    [ "$count" -gt 1 ] && name="$name and $((count - 1)) more tag(s)"
    option_cmd "image:$id" "also ${name:-${id:7:12} (no tag)}, unused and over $OLD_DAYS days old (docker image rm)" "$kb"
  done
}
# Removes one approved image, only if it is still unused and old. Without --force, Docker also refuses an
# image that a container uses.
remove_image() {
  local names used
  docker image inspect "$1" >/dev/null 2>&1 || skip_item "no longer there"
  used=$(docker ps -aq --filter "ancestor=$1") || return 1
  [ -z "$used" ] || skip_item "a container uses it now"
  is_old "$1" || skip_item "pulled or tagged again since the scan"
  names=$(tags "$1")
  docker image rm ${names:-"$1"}
}
run_cmd() {
  local_docker || skip_item "Docker is not running on this Mac"
  case "${1:-}" in
    "") docker image prune -f ;;
    image:?*) remove_image "${1#image:}" ;;
    *) echo "unknown option: $1"; return 1 ;;
  esac
}
. "${TMPURA_LIB:-${0%/*}/../lib}/task.sh"
