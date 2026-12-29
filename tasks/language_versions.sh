#!/bin/bash
TITLE="Old language versions: Node, Python, Rust"
SECTION=installs; OS=darwin
RISK_NOTE="projects that need a removed version fail until you install it again; packages installed globally in it are gone"
NVM="${NVM_DIR:-$HOME/.nvm}"
PYENV="${PYENV_ROOT:-$HOME/.pyenv}"
UNSEARCHED=""
RUSTUP="${RUSTUP_HOME:-$HOME/.rustup}"
# The default and the newest version of each tool are never offered.
newest() { sort -t. -k1,1n -k2,2n -k3,3n | tail -1; }
# Version files of projects, as "<file name>\t<first version in it>\t<path>".
version_files() {
  find "$HOME" -maxdepth 4 \( -path "$HOME/Library" -o -name node_modules -o \( -name '.*' -type d ! -path "$HOME" \) \) -prune \
      -o -type f \( -name .nvmrc -o -name .node-version -o -name .python-version -o -name rust-toolchain -o -name rust-toolchain.toml \) -print 2>/dev/null |
    while IFS= read -r f; do
      case "$f" in
        *.toml) v=$(sed -n 's/^ *channel *= *"\([^"]*\)".*/\1/p' "$f" | head -1) ;;
        *) v=$(grep -m1 . "$f" | tr -d ' \r') ;;
      esac
      case "$v" in lts/*) v=$(nvm_version "$v") ;;
      esac
      [ -n "$v" ] && printf '%s\t%s\t%s\n' "${f##*/}" "${v#v}" "$f"
    done
}
# The first project whose version file asks for this version ("20" and "20.1" also ask for 20.1.5).
asked_by() { # <version> <file name pattern>
  printf '%s\n' "$FILES" | awk -F'\t' -v v="$1" -v names="$2" '$1 ~ names && (v == $2 || index(v, $2 ".") == 1 || index(v, $2 "-") == 1) {print $3; exit}'
}
reason() { # <project file, '' = none> <names of version files>
  local tilde="~"
  if [ -n "$1" ]; then printf 'NEEDED: %s asks for it' "${1/#$HOME/$tilde}"
  else printf 'not the default, and no %s asks for it (searched 4 folders deep%s)' "$2" "$UNSEARCHED"; fi
}
# A process runs a program of this version.
running() { [ -n "$(lsof -t -- "$1/bin/"* 2>/dev/null | head -1)" ] && echo "a running program"; }

# The installed Node version an nvm alias or version leads to; aliases can name other aliases ("lts/*" →
# "lts/jod" → v22…). '' = none.
nvm_version() { # <alias or version>
  local v=$1 hop all
  all=$(ls "$NVM/versions/node" 2>/dev/null | sed 's/^v//')
  for hop in 1 2 3 4; do
    case "$v" in node|stable) printf '%s\n' "$all" | newest; return 0 ;; esac
    [ -f "$NVM/alias/$v" ] || break
    v=$(cat "$NVM/alias/$v")
  done
  v=${v#v}
  printf '%s\n' "$all" | awk -v v="$v" '$0 == v || index($0, v ".") == 1' | newest
}
nvm_default() { [ -f "$NVM/alias/default" ] && nvm_version "$(cat "$NVM/alias/default")"; }
node_versions() {
  local all default last v dir packages by
  [ -d "$NVM/versions/node" ] || return 0
  all=$(ls "$NVM/versions/node" | sed -n 's/^v\([0-9][0-9.]*\)$/\1/p')
  default=$(nvm_default); last=$(printf '%s\n' "$all" | newest)
  if [ -f "$NVM/alias/default" ] && [ -z "$default" ]; then
    note "nvm's default version is not clear, so no Node version is offered"; return 0
  fi
  for v in $all; do
    [ "$v" = "$default" ] || [ "$v" = "$last" ] && continue
    dir="$NVM/versions/node/v$v"
    packages=$(ls "$dir/lib/node_modules" 2>/dev/null | grep -vxE 'npm|corepack' | tr '\n' ' ')
    by=$(asked_by "$v" '^\.(nvmrc|node-version)$')
    member_path "$dir" "Node $v (nvm)" manual \
      "$(reason "$by" '.nvmrc or .node-version'); ${packages:+global packages are lost: ${packages% }; }back with: nvm install $v" "$(running "$dir")"
  done
}
python_versions() {
  local all default last v dir envs by
  [ -d "$PYENV/versions" ] || return 0
  # Real versions only: a link there is a virtual environment, kept inside its version.
  all=$(for dir in "$PYENV/versions/"*; do [ -d "$dir" ] && [ ! -L "$dir" ] && printf '%s\n' "${dir##*/}"; done | grep -xE '[0-9]+\.[0-9]+\.[0-9]+')
  default=$(cat "$PYENV/version" 2>/dev/null); last=$(printf '%s\n' "$all" | newest)
  for v in $all; do
    printf '%s\n' $default | grep -qxF "$v" && continue
    [ "$v" = "$last" ] && continue
    dir="$PYENV/versions/$v"
    envs=$(ls "$dir/envs" 2>/dev/null | tr '\n' ' ')
    by=$(asked_by "$v" '^\.python-version$')
    member_path "$dir" "Python $v (pyenv)" manual \
      "$(reason "$by" .python-version); ${envs:+DELETES the virtual environments ${envs% }; }every virtual environment made from it stops working; back with: pyenv install $v" "$(running "$dir")"
  done
}
rust_line() { rustup toolchain list 2>/dev/null | grep -E "^$1( |\$)"; }
rust_versions() {
  local name by
  command -v rustup >/dev/null && [ -d "$RUSTUP/toolchains" ] || return 0
  # Kept: the default and active ones, and one a folder override uses.
  rustup toolchain list 2>/dev/null | grep -vE '\((.*)?(default|active)' | awk '{print $1}' | while IFS= read -r name; do
    [ -d "$RUSTUP/toolchains/$name" ] && [ ! -L "$RUSTUP/toolchains/$name" ] || continue
    rustup override list 2>/dev/null | grep -qF "$name" && continue
    by=$(asked_by "${name%-*-apple-darwin}" '^rust-toolchain')
    member_cmd "rust:$name" "Rust $name (rustup)" "$(dir_kb "$RUSTUP/toolchains/$name")" manual \
      "$(reason "$by" rust-toolchain); back with: rustup toolchain install ${name%-*-apple-darwin}" "$(running "$RUSTUP/toolchains/$name")"
  done
}
scan() {
  if [ ! -d "$NVM/versions/node" ] && [ ! -d "$PYENV/versions" ] && [ ! -d "$RUSTUP/toolchains" ]; then return 0; fi
  # A project in a folder macOS blocks could still ask for a version: say that it was not searched.
  local d
  for d in Desktop Documents Downloads; do
    readable "$HOME/$d" || { [ ! -d "$HOME/$d" ] || UNSEARCHED="$UNSEARCHED, but not in ~/$d: no access"; }
  done
  FILES=$(version_files)
  node_versions
  python_versions
  rust_versions
  return 0
}
run_cmd() {
  local name=${1#rust:}
  [ "$name" != "${1:-}" ] || { echo "unknown item: ${1:-}"; return 1; }
  rust_line "$name" >/dev/null || skip_item "no longer installed"
  rust_line "$name" | grep -qE 'default|active' && skip_item "now the default or active version"
  [ -z "$(running "$RUSTUP/toolchains/$name")" ] || skip_item "in use by a running program"
  rustup toolchain uninstall "$name"
}
# Checked again before deleting: the version may be the default now, or running.
run_item() {
  case "$1" in @*) set -- "${1#@}"; run_cmd "${1#@}"; return ;; esac
  [ -z "$(running "$1")" ] || skip_item "in use by a running program"
  case "$1" in
    "$NVM/versions/node/v"*) [ "$(nvm_default)" != "${1##*/v}" ] || skip_item "now nvm's default version" ;;
    "$PYENV/versions/"*) grep -qxF "${1##*/}" "$PYENV/version" 2>/dev/null && skip_item "now pyenv's default version" ;;
    *) echo "unknown item: $1"; return 1 ;;
  esac
  safe_rm "$1" || return 1
  case "$1" in "$PYENV/"*) command -v pyenv >/dev/null && pyenv rehash ;; esac
  return 0
}
. "${TMPURA_LIB:-${0%/*}/../lib}/task.sh"
