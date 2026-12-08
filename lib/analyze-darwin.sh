#!/bin/bash
# lib/analyze-darwin.sh — findings cleansh does not act on itself; the user decides.
#
# Output, tab-separated lines; a block starts with "block", the other lines belong to it:
#   block\t<warn|info>\t<title>
#   text\t<explanation>
#   cmd\t<command>          copied to the clipboard on Enter
#   row\t<label>\t<value>   one line of a list; the value is copied on Enter
#   bar\t<caption>\t<label>\t<kB>\t<color>[\t<label>\t<kB>\t<color>…]
#                          a bar of segments; color is an Ink color name, "none" = empty
set -u
PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
export HOMEBREW_NO_AUTO_UPDATE=1

block() { printf 'block\t%s\t%s\n' "$1" "$2"; }
text() { printf 'text\t%s\n' "$*"; }
cmd() { printf 'cmd\t%s\n' "$*"; }
gb() { awk -v kb="$1" 'BEGIN {printf "%.1f GB", kb / 1048576}'; }
# "kB path" lines → rows "size  ~/path" that copy the path
size_rows() {
  while read -r kb path; do
    printf 'row\t%8s  %s\t%s\n' "$(gb "$kb")" "${path/#$HOME/~}" "$path"
  done
}
is_num() { case "$1" in ''|*[!0-9]*) return 1 ;; esac; }

# ---------- disk ----------
read -r total free <<<"$(df -k "$HOME" | awk 'NR==2 {print $2, $4}')"
level=info; color=cyan; [ "$free" -lt $((15 * 1048576)) ] && { level=warn; color=red; }
block $level "Disk: $(gb "$free") free of $(gb "$total")"
printf 'bar\tof %s\tused\t%s\t%s\tfree\t%s\tnone\n' "$(gb "$total")" $((total - free)) $color "$free"
text "Used includes other volumes and purgeable space macOS frees on demand. macOS needs roughly 15 GB free for updates and swap: run the cleanup, then check the large folders and files below."

# ---------- memory and uptime ----------
# Memory split like Activity Monitor: app, wired, compressed, cached files, free (all in kB).
mem_kb=$(( $(sysctl -n hw.memsize) / 1024 ))
read -r app wired compressed cached <<<"$(vm_stat | awk -v ps="$(pagesize)" '
  {gsub(/\./, "", $NF); v[$0] = $NF}
  /^Anonymous pages/ {anon = $NF} /^Pages purgeable/ {purg = $NF} /^Pages wired down/ {wired = $NF}
  /^Pages occupied by compressor/ {comp = $NF} /^File-backed pages/ {file = $NF}
  END {k = ps / 1024; printf "%d %d %d %d\n", (anon - purg) * k, wired * k, comp * k, (file + purg) * k}')"
mem_free=$(( mem_kb - app - wired - compressed - cached )); [ "$mem_free" -lt 0 ] && mem_free=0
read -r swap_total swap_used <<<"$(sysctl -n vm.swapusage 2>/dev/null |
  awk '{for (i = 1; i < NF; i++) if ($i == "=") v[$(i - 1)] = $(i + 1)} END {printf "%d %d\n", v["total"] * 1024, v["used"] * 1024}')"
freepct=$(memory_pressure -Q 2>/dev/null | sed -n 's/.*percentage: \([0-9]*\)%.*/\1/p')
level=info; [ "${swap_used%.*}" -gt 4194304 ] && level=warn
block $level "Memory: ${freepct:-?} % available, swap $(gb "${swap_used%.*}") used"
printf 'bar\tof %s RAM\tapps\t%s\tyellow\twired\t%s\tred\tcompressed\t%s\tmagenta\tcached\t%s\tblue\tfree\t%s\tnone\n' \
  "$(gb "$mem_kb")" "$app" "$wired" "$compressed" "$cached" "$mem_free"
[ "${swap_total%.*}" -gt 0 ] && printf 'bar\tof %s swap\tused\t%s\tyellow\tfree\t%s\tnone\n' \
  "$(gb "${swap_total%.*}")" "${swap_used%.*}" $(( ${swap_total%.*} - ${swap_used%.*} ))
text "Apps and wired memory are in use; compressed is app memory squeezed to fit; cached files are released when apps need memory. Swap over a few GB means apps do not fit in memory and the Mac slows down: quit heavy apps (list below) or restart."

boot=$(sysctl -n kern.boottime 2>/dev/null | sed 's/.*sec = \([0-9]*\),.*/\1/')
if is_num "$boot"; then
  days=$(( ($(date +%s) - boot) / 86400 ))
  if [ "$days" -gt 14 ]; then
    block info "Running for $days days without a restart"
    text "A restart frees swap and clears stuck processes."
    cmd "sudo shutdown -r now"
  fi
fi

# ---------- processes ----------
block info "Top processes by CPU"
text "CPU use is a moving average. Enter copies the command to quit the process."
ps -Aceo pcpu=,pid=,comm= 2>/dev/null | sort -rn | head -5 |
  while read -r cpu pid name; do printf 'row\t%6s %%  %s (pid %s)\tkill %s\n' "$cpu" "$name" "$pid" "$pid"; done

block info "Top processes by memory"
ps -Aceo rss=,pid=,comm= 2>/dev/null | sort -rn | head -5 |
  while read -r rss pid name; do printf 'row\t%8s  %s (pid %s)\tkill %s\n' "$(gb "$rss")" "$name" "$pid" "$pid"; done

# ---------- updates ----------
n=$(tmutil listlocalsnapshots / 2>/dev/null | grep -c 'os\.update')
if [ "$n" -gt 0 ]; then
  block warn "A downloaded macOS update is waiting ($n snapshots hold disk space)"
  text "Install it in System Settings → General → Software Update; the space is freed after installing."
  cmd "open x-apple.systempreferences:com.apple.Software-Update-Settings.extension"
fi

if command -v brew >/dev/null; then
  outdated=$(brew outdated -q 2>/dev/null)
  if [ -n "$outdated" ]; then
    block info "Homebrew: $(printf '%s\n' "$outdated" | grep -c .) outdated packages"
    text "Old versions are removed by the Homebrew cleanup task afterwards. Enter on a package copies its upgrade command."
    cmd "brew upgrade"
    printf 'row\tall %s packages\tbrew upgrade %s\n' "$(printf '%s\n' "$outdated" | grep -c .)" "$(printf '%s' "$outdated" | tr '\n' ' ')"
    printf '%s\n' "$outdated" | while read -r p; do printf 'row\t%s\tbrew upgrade %s\n' "$p" "$p"; done
  fi
fi

# ---------- background items ----------
agents=$(ls -d "$HOME/Library/LaunchAgents"/*.plist /Library/LaunchAgents/*.plist /Library/LaunchDaemons/*.plist 2>/dev/null |
  grep -v '/com\.apple\.')
if [ -n "$agents" ]; then
  block info "Background items from third parties: $(printf '%s\n' "$agents" | grep -c .)"
  text "They start with the Mac. Turn off unused ones in System Settings → General → Login Items, or unload one with the command below. Enter on an item copies its path."
  cmd "launchctl bootout gui/$(id -u) ~/Library/LaunchAgents/<file>.plist"
  printf '%s\n' "$agents" | while read -r p; do printf 'row\t%s\t%s\n' "${p/#$HOME/~}" "$p"; done
fi

# ---------- developer leftovers ----------
dev_dir() { # <title> <path> <explanation> <command>
  [ -d "$2" ] || return 0
  local kb; kb=$(du -sk "$2" 2>/dev/null | awk '{print $1}')
  [ "${kb:-0}" -gt 1048576 ] || return 0
  block info "$1: $(gb "$kb")"
  text "$3"
  cmd "$4"
  printf '%s %s\n' "$kb" "$2" | size_rows
}
dev_dir "Xcode DerivedData" "$HOME/Library/Developer/Xcode/DerivedData" \
  "Build products; Xcode rebuilds them." "rm -rf ~/Library/Developer/Xcode/DerivedData/*"
dev_dir "iOS simulators" "$HOME/Library/Developer/CoreSimulator/Devices" \
  "Simulators for runtimes that are no longer installed can go." "xcrun simctl delete unavailable"
dev_dir "iPhone/iPad backups" "$HOME/Library/Application Support/MobileSync/Backup" \
  "Old device backups. Delete them in Finder → device → Manage Backups." "open ~/Library/Application\\ Support/MobileSync/Backup"

if command -v docker >/dev/null && docker info >/dev/null 2>&1; then
  block info "Docker disk usage"
  text "Unused images, containers and build cache can be removed."
  cmd "docker system prune"
  docker system df --format '{{.Type}}\t{{.Size}}\t{{.Reclaimable}}' 2>/dev/null |
    while IFS=$'\t' read -r type size reclaim; do printf 'row\t%-14s %10s, reclaimable %s\tdocker system df\n' "$type" "$size" "$reclaim"; done
fi

# ---------- large folders and files ----------
block info "Largest app data folders (over 2 GB)"
text "Delete the data inside the app, or uninstall it. Enter copies the path."
du -sk "$HOME/Library/Application Support"/* "$HOME/Library/Containers"/* 2>/dev/null |
  sort -rn | awk '$1 > 2097152' | head -10 | size_rows

block info "Files over 1 GB outside ~/Library"
text "Enter copies the path."
find "$HOME" \( -path "$HOME/Library" -o -name '.*' -o -name node_modules \) -prune \
    -o -type f -size +1G -exec du -sk {} + 2>/dev/null |
  sort -rn | head -20 | size_rows
exit 0
