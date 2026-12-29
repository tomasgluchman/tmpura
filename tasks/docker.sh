#!/bin/bash
TITLE="Docker: leftover images, build cache, old images and containers"
SECTION=installs; OS=darwin; RECOMMENDED=yes
RISK_NOTE="the next image build is slower; volumes and everything a container uses are kept (see Analysis for a list)"
OLD_DAYS=30
# Only a Docker on this Mac: the current context or DOCKER_HOST can point to a server.
local_docker() {
  command -v docker >/dev/null || return 1
  local host=${DOCKER_HOST:-}
  [ -n "$host" ] || host=$(docker context inspect --format '{{.Endpoints.docker.Host}}' 2>/dev/null)
  case "$host" in unix://*) docker info >/dev/null 2>&1 ;; *) return 1 ;; esac
}
# The newest date in JSON times on stdin, YYYY-MM-DD.
newest_date() { grep -oE '"[0-9]{4}-[0-9]{2}-[0-9]{2}T' | tr -d '"T' | sort | tail -1; }
is_old() { # <YYYY-MM-DD>
  [ -n "$1" ] && [[ "$1" < "$(date -v-${OLD_DAYS}d +%Y-%m-%d)" ]]
}
# Built, or last tagged here (pulled or built). Docker does not record when an image was last used.
image_date() { docker image inspect --format '{{json .Created}} {{json .Metadata.LastTagTime}}' "$1" 2>/dev/null | newest_date; }
# Created or last stopped.
container_date() { docker container inspect --format '{{json .Created}} {{json .State.FinishedAt}}' "$1" 2>/dev/null | newest_date; }
tags() { docker image inspect --format '{{range .RepoTags}}{{println .}}{{end}}' "$1" 2>/dev/null | grep .; }
# "<id> <size as Docker prints it>" lines → "<id> <kB>"
to_kb() {
  awk 'NF > 1 {n = $2 + 0; u = $2; gsub(/[0-9.]/, "", u)
    printf "%s %.0f\n", $1, n * (u == "TB" ? 1e12 : u == "GB" ? 1e9 : u == "MB" ? 1e6 : u == "kB" ? 1e3 : 1) / 1024}'
}
sum_kb() { awk '{s += $2} END {print s + 0}'; }
# One item per image and container: a plan then names exactly the ones the user approved. The size is what
# only this image uses; layers shared with other images stay until the last one is gone.
scan() {
  local_docker || return 0
  local usage dangling images id kb name count day image size
  dangling=$(docker image ls --no-trunc -q --filter dangling=true) || return 1
  usage=$(docker system df -v --format '{{range .Images}}image {{.ID}} {{.Containers}} {{.UniqueSize}}{{println}}{{end}}{{range .BuildCache}}cache {{.ID}} {{.InUse}}{{.Shared}} {{.Size}}{{println}}{{end}}') || return 1
  images=$(printf '%s\n' "$usage" | awk '$1 == "image" && $3 == "0" {print $2, $4}' | to_kb) # no container uses them, running or stopped
  if [ -n "$dangling" ]; then
    kb=$(printf '%s\n' "$images" | grep -F "$dangling" | sum_kb)
    [ "$kb" -gt 0 ] || kb=-
    member_cmd dangling "Untagged leftovers of builds and pulls (docker image prune)" "$kb" yes
  fi
  kb=$(printf '%s\n' "$usage" | awk '$1 == "cache" && $3 == "falsefalse" {print $2, $4}' | to_kb | sum_kb)
  REFILLS=yes member_cmd build-cache "Build cache (docker builder prune)" "$kb" yes "the next build of each image runs all its steps again"
  [ -z "$images" ] || printf '%s\n' "$images" | while read -r id kb; do
    printf '%s\n' "$dangling" | grep -qxF "$id" && continue
    day=$(image_date "$id"); is_old "$day" || continue
    name=$(tags "$id" | head -1); count=$(tags "$id" | grep -c .)
    [ "$count" -gt 1 ] && name="$name and $((count - 1)) more tag(s)"
    member_cmd "image:$id" "Image ${name:-${id:7:12} (no tag)}" "$kb" manual \
      "no container uses it, last pulled, tagged or built $day; pulled again when needed, but one you built and did not push is gone for good"
  done
  docker ps -a --no-trunc --size --filter status=exited --filter status=created --filter status=dead \
      --format '{{.ID}}\t{{.Names}}\t{{.Image}}\t{{.Size}}' | while IFS=$'\t' read -r id name image size; do
    day=$(container_date "$id"); is_old "$day" || continue
    kb=$(printf '%s %s\n' "$id" "${size%% *}" | to_kb | sum_kb)
    [ "$kb" -gt 0 ] || kb=1 # small, but it keeps its image from being offered
    member_cmd "container:$id" "Stopped container $name (image $image)" "$kb" manual \
      "not running since $day; files written inside it are gone for good, its volumes stay; docker compose up or docker run makes a new one"
  done
}
# Without --force, Docker also refuses an image that a container uses.
remove_image() {
  local names used
  docker image inspect "$1" >/dev/null 2>&1 || skip_item "no longer there"
  used=$(docker ps -aq --filter "ancestor=$1") || return 1
  [ -z "$used" ] || skip_item "a container uses it now"
  is_old "$(image_date "$1")" || skip_item "pulled or tagged again since the scan"
  names=$(tags "$1")
  docker image rm ${names:-"$1"}
}
# Without --force, Docker refuses a running container. Its volumes stay (no --volumes).
remove_container() {
  local state
  state=$(docker container inspect --format '{{.State.Status}}' "$1" 2>/dev/null) || skip_item "no longer there"
  case "$state" in exited|created|dead) ;; *) skip_item "it is $state now" ;; esac
  is_old "$(container_date "$1")" || skip_item "it ran again since the scan"
  docker container rm "$1"
}
run_cmd() {
  local_docker || skip_item "Docker is not running on this Mac"
  case "${1:-}" in
    dangling) docker image prune -f ;;
    # The builder of the current context: another selected one can be on a server.
    build-cache) BUILDX_BUILDER=$(docker context show) docker builder prune -af ;;
    image:?*) remove_image "${1#image:}" ;;
    container:?*) remove_container "${1#container:}" ;;
    *) echo "unknown item: ${1:-}"; return 1 ;;
  esac
}
. "${TMPURA_LIB:-${0%/*}/../lib}/task.sh"
