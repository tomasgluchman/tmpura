#!/bin/bash
TITLE="Package managers: download caches"
RECOMMENDED=yes
RISK_NOTE="packages are downloaded again on the next install or build, so that one is slower and needs a network"
# One item per tool, each for one folder or the tool's own clean command. Left out on purpose:
#   pnpm's store without pnpm: projects can link into it, only `pnpm store prune` knows what is unused
#   Deno's location_data: data apps saved (localStorage, KV); `deno clean` would delete it too
#   Poetry's cache folder: it holds virtual environments
YARN="$HOME/Library/Caches/Yarn"; YARN_BERRY="$HOME/.yarn/berry/cache"
DENO="${DENO_DIR:-$HOME/Library/Caches/deno}"
CARGO="${CARGO_HOME:-$HOME/.cargo}"
GRADLE="${GRADLE_USER_HOME:-$HOME/.gradle}/caches"
PODS="$HOME/Library/Caches/CocoaPods"
MAVEN="$HOME/.m2/repository"
# The folder a tool says it uses (its config can move it), else the usual one. Asked from the home folder:
# a project's own settings must not count.
folder_of() { # <usual folder> <command>...
  local usual=$1 dir; shift
  dir=$(cd "$HOME" && "$@" 2>/dev/null | tail -1)
  case "$dir" in /?*) printf '%s' "${dir%/}" ;; *) printf '%s' "$usual" ;; esac
}
npm_dir() {
  if command -v npm >/dev/null; then folder_of "$HOME/.npm" npm config get cache; else printf '%s' "$HOME/.npm"; fi
}
bun_dir() { folder_of "${BUN_INSTALL_CACHE_DIR:-${BUN_INSTALL:-$HOME/.bun}/install/cache}" bun pm cache; }
npm_old() { # npm logs and npx packages older than 30 days, NUL-separated
  local dir; dir=$(npm_dir)
  case "$dir" in "$HOME"/?*) ;; *) return 0 ;; esac # safe_rm deletes only in the home folder
  { find "$dir/_logs" -type f -mtime +30 -print0
    find "$dir/_npx" -mindepth 1 -maxdepth 1 -mtime +30 -print0; } 2>/dev/null
}
cargo_busy() { pgrep -x cargo >/dev/null 2>&1 && echo cargo; }
gradle_busy() { pgrep -f GradleDaemon >/dev/null 2>&1 && echo "Gradle (gradle --stop ends it)"; }
maven_busy() { pgrep -f org.codehaus.plexus.classworlds.launcher.Launcher >/dev/null 2>&1 && echo Maven; }
size() { dir_kb "$@"; }
scan() {
  if command -v npm >/dev/null; then member_cmd npm "npm (npm cache clean)" "$(size "$(npm_dir)/_cacache")" yes; fi
  member_cmd npm-old "npm logs and npx packages older than 30 days" "$(npm_old | xargs -0 du -sk 2>/dev/null | awk '{s += $1} END {print s + 0}')" yes
  if command -v pnpm >/dev/null; then REFILLS=no member_cmd pnpm "pnpm, packages no project uses (pnpm store prune)" - yes; fi
  member_cmd yarn "Yarn 1" "$(size "$YARN")" yes
  member_cmd yarn-berry "Yarn 2 and newer" "$(size "$YARN_BERRY")" no "projects with Plug'n'Play run straight from this folder: they fail until you run yarn install in them"
  if has pip3; then member_cmd pip "pip (pip3 cache purge)" "$(size "$(folder_of "$HOME/Library/Caches/pip" pip3 cache dir)")" yes; fi
  if command -v uv >/dev/null; then member_cmd uv "uv (uv cache clean)" "$(size "$(folder_of "$HOME/.cache/uv" uv cache dir)")" yes; fi
  if command -v bun >/dev/null; then member_cmd bun "bun (bun pm cache)" "$(size "$(bun_dir)")" yes; fi
  member_cmd deno "Deno, downloaded and compiled modules" "$(size "$DENO/npm" "$DENO/remote" "$DENO/gen")" yes "data that apps saved with Deno (localStorage, KV) is kept"
  if command -v go >/dev/null; then
    member_cmd go "Go build cache (go clean -cache)" "$(size "$(go env GOCACHE)")" yes
    member_cmd go-modules "Go modules (go clean -modcache)" "$(size "$(go env GOMODCACHE)")" no "every Go project downloads its modules again; private modules need access to their server"
  fi
  member_cmd cargo "Rust crates (Cargo registry and git checkouts)" "$(size "$CARGO/registry/cache" "$CARGO/registry/src" "$CARGO/git/checkouts" "$CARGO/git/db")" yes "" "$(cargo_busy)"
  member_cmd gradle "Gradle" "$(size "$GRADLE")" yes "" "$(gradle_busy)"
  member_cmd cocoapods "CocoaPods" "$(size "$PODS")" yes
  member_cmd maven "Maven (~/.m2/repository)" "$(size "$MAVEN")" no "packages you built yourself (mvn install) are here too and are not downloaded again: build them again" "$(maven_busy)"
}
free_of() { [ -z "$1" ] || skip_item "in use by $1"; }
clean_paths() { # <path>... — the ones that exist
  local p rc=0
  for p in "$@"; do [ ! -e "$p" ] || safe_rm "$p" || rc=1; done
  return $rc
}
run_cmd() {
  cd "$HOME" || return 1 # not in a project, whose settings could point elsewhere
  case "${1:-}" in
    npm) npm cache clean --force ;;
    npm-old) npm_old | { rc=0; while IFS= read -r -d '' p; do safe_rm "$p" || rc=1; done; exit $rc; } ;;
    pnpm) pnpm store prune ;;
    yarn) clean_paths "$YARN" ;;
    yarn-berry) clean_paths "$YARN_BERRY" ;;
    pip) has pip3 || skip_item "pip3 is no longer installed"; pip3 cache purge ;;
    uv) uv cache clean ;;
    bun) bun pm cache rm ;;
    deno) clean_paths "$DENO/npm" "$DENO/remote" "$DENO/gen" ;;
    go) go clean -cache ;;
    go-modules) go clean -modcache ;;
    cargo) free_of "$(cargo_busy)"; clean_paths "$CARGO/registry/cache" "$CARGO/registry/src" "$CARGO/git/checkouts" "$CARGO/git/db" ;;
    gradle) free_of "$(gradle_busy)"; clean_paths "$GRADLE" ;;
    cocoapods) clean_paths "$PODS" ;;
    maven) free_of "$(maven_busy)"; clean_paths "$MAVEN" ;;
    *) echo "unknown item: ${1:-}"; return 1 ;;
  esac
}
. "${TMPURA_LIB:-${0%/*}/../lib}/task.sh"
