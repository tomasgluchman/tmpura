#!/bin/bash
# lib/analyze-darwin.sh — findings tmpura does not act on itself; the user decides.
#
# Output, tab-separated lines; a block starts with "block", the other lines belong to it:
#   block\t<warn|info>\t<title>
#   text\t<explanation>
#   cmd\t<command>          copied to the clipboard on Enter
#   row\t<label>\t<value>   one line of a list; the value is copied on Enter
#   bar\t<caption>\t<label>\t<kB>\t<color>[\t<label>\t<kB>\t<color>…]
#                          a bar of segments; color is an Ink color name, "none" = empty
#   denied\t<path>         a folder macOS does not let tmpura read; it needs no block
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
    printf 'row\t%8s  %s\t%s\n' "$(gb "$kb")" "${path/#$HOME/$TILDE}" "$path"
  done
}
# "~" in a replacement is expanded to $HOME by bash 5.2+, from a variable it is not.
TILDE="~"
is_num() { case "$1" in ''|*[!0-9]*) return 1 ;; esac; }

# ---------- access ----------
# macOS privacy protection makes blocked folders look empty: name them, or the findings below mislead.
for d in Desktop Documents Downloads .Trash Library/Containers "Library/Application Support/MobileSync/Backup"; do
  [ -d "$HOME/$d" ] && ! ls "$HOME/$d" >/dev/null 2>&1 && printf 'denied\t%s\n' "$HOME/$d"
done
errors=$(mktemp "${TMPDIR:-/tmp}/tmpura.XXXXXX") || exit 1
trap 'rm -f "$errors"' EXIT
# After a search with 2>"$errors": says how many places are missing from it.
unread() {
  local n; n=$(grep -cE 'Operation not permitted|Permission denied' "$errors")
  [ "$n" -eq 0 ] || text "$n places could not be read and are missing here."
}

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
    text "A restart frees swap and clears stuck processes. The command asks every app to quit first, so you can save your work; an app that waits for your answer stops the restart."
    cmd "osascript -e 'tell application \"System Events\" to restart'"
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

# Restarting these needs root, and tmpura never runs sudo for them: the user copies the command. Only while the
# service uses a lot of CPU (over 80 %), as for the services tmpura restarts itself (hot in lib/task.sh).
stuck() { # <process> <title> <what happens> <command>
  LC_ALL=C ps -Aceo pcpu=,comm= 2>/dev/null | awk -v name="$1" '{cpu = $1; sub(/^ *[0-9.]+ +/, "")} $0 == name && cpu > 80 {found = 1} END {exit !found}' || return 0
  block warn "$2"
  text "$3 It needs an administrator password, so run the command yourself in a terminal."
  cmd "$4"
}
stuck coreaudiod "Audio service is using a lot of CPU" \
  "Restarting it often helps. All sound, calls included, cuts out for a few seconds." "sudo killall coreaudiod"
stuck bluetoothd "Bluetooth service is using a lot of CPU" \
  "Restarting it often helps. Bluetooth mouse, keyboard and headphones disconnect for a few seconds: have a wired keyboard or trackpad at hand." "sudo pkill -x bluetoothd"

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
  printf '%s\n' "$agents" | while read -r p; do printf 'row\t%s\t%s\n' "${p/#$HOME/$TILDE}" "$p"; done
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
dev_dir "iOS simulators" "$HOME/Library/Developer/CoreSimulator/Devices" \
  "Simulators for runtimes that are no longer installed can go." "xcrun simctl delete unavailable"
dev_dir "iPhone/iPad backups" "$HOME/Library/Application Support/MobileSync/Backup" \
  "Old device backups. Delete them in Finder → device → Manage Backups." "open ~/Library/Application\\ Support/MobileSync/Backup"

if command -v docker >/dev/null && docker info >/dev/null 2>&1; then
  block info "Docker disk usage"
  text "The Docker cleanup task offers what no container uses. Images in use and volumes are only listed here: a volume can hold a database, and nothing brings it back. Enter copies a command that shows the details."
  cmd "docker system df -v"
  docker system df --format '{{.Type}}\t{{.Size}}\t{{.Reclaimable}}' 2>/dev/null |
    while IFS=$'\t' read -r type size reclaim; do printf 'row\t%-14s %10s, reclaimable %s\tdocker system df\n' "$type" "$size" "$reclaim"; done
  docker ps -a --format '{{.Image}}\t{{.Names}}\t{{.State}}' 2>/dev/null | sort |
    while IFS=$'\t' read -r image name state; do
      printf 'row\timage %s, used by %s (%s)\tdocker image inspect %s\n' "$image" "$name" "$state" "$image"
    done
  docker system df -v --format '{{range .Volumes}}{{.Name}} {{.Links}} {{.Size}}{{println}}{{end}}' 2>/dev/null |
    while read -r name links size; do
      [ -n "$name" ] && printf 'row\tvolume %s, %s, used by %s container(s)\tdocker volume inspect %s\n' "$name" "$size" "$links" "$name"
    done
fi

# ---------- virtual machines ----------
# vm_block <title> <how to reclaim space> <command> <path>... — one row per existing VM (bundle, folder
# or disk image): size, name and the last change of any of its files (≈ last used); Enter copies the
# path. Shown from 1 GB in total.
vm_block() {
  local title=$1 tip=$2 command=$3 rows="" total=0 kb p name used; shift 3
  for p in "$@"; do
    [ -e "$p" ] || continue
    kb=$(du -sk "$p" 2>/dev/null | awk '{print $1}')
    used=$(find "$p" -type f -exec stat -f '%m' {} + 2>/dev/null | sort -n | tail -1)
    name=${p%/diffdisk}; name=${name##*/}
    total=$((total + ${kb:-0}))
    rows+=$(printf 'row\t%8s  %s, last used %s\t%s' "$(gb "${kb:-0}")" "$name" "$(date -r "${used:-0}" +%Y-%m-%d)" "$p")$'\n'
  done
  [ "$total" -gt 1048576 ] || return 0
  block info "$title: $(gb "$total")"
  text "$tip"
  cmd "$command"
  printf '%s' "$rows"
}
vm_block "UTM virtual machines" \
  "Delete VMs you no longer use in UTM, or with utmctl delete <name> (no confirmation). A disk image does not shrink when the guest deletes files: stop the VM, then Edit → the drive → Reclaim Space. The command lists the VMs." \
  "/Applications/UTM.app/Contents/MacOS/utmctl list" "$HOME/Library/Containers/com.utmapp.UTM/Data/Documents"/*.utm
vm_block "Parallels virtual machines" \
  "Delete VMs you no longer use in Parallels Desktop, and use Free Up Disk Space on the ones you keep. The command lists the VMs." \
  "prlctl list -a" "$HOME/Parallels"/*.pvm
vm_block "VMware Fusion virtual machines" \
  "Delete VMs you no longer use; on the ones you keep, stop the VM, then Settings → Hard Disk → Clean Up Virtual Machine. The command lists the running VMs." \
  "vmrun list" "$HOME/Virtual Machines.localized"/*.vmwarevm "$HOME/Virtual Machines"/*.vmwarevm
vm_block "Docker Desktop disk image" \
  "Holds every image, container, volume and the build cache. The command removes unused images, stopped containers and the build cache; Docker Desktop → Troubleshoot → Clean / Purge data empties it all." \
  "docker system prune -a" "$HOME/Library/Containers/com.docker.docker/Data/vms/0/data/Docker.raw"
vm_block "Lima and Colima VMs" \
  "limactl delete <name> removes a VM (colima delete for Colima); limactl prune removes downloaded images. The command lists the VMs." \
  "limactl list" "$HOME/.lima"/*/diffdisk "$HOME/.colima/_lima"/*/diffdisk
vm_block "Tart VMs" \
  "tart delete <name> removes a VM; tart prune removes cached images. The command lists the VMs." \
  "tart list" "$HOME/.tart/vms"/* "$HOME/.tart/cache"
vm_block "Android emulators" \
  "Delete emulators you no longer use in Android Studio → Device Manager, or with avdmanager delete avd -n <name>. The command lists them." \
  "avdmanager list avd" "$HOME/.android/avd"/*.avd
vm_block "Vagrant boxes" \
  "Base images Vagrant keeps for new VMs. The command removes old versions of the boxes; vagrant box remove <name> removes one." \
  "vagrant box prune" "$HOME/.vagrant.d/boxes"/*
vm_block "Claude Cowork VM" \
  "The Linux VM behind Cowork in the Claude app. Claude should set it up again on the next Cowork use (not verified: try it when you can do without Cowork for a while). The command quits Claude, then deletes it." \
  "osascript -e 'quit app \"Claude\"' && sleep 5 && rm -rf ~/Library/Application\\ Support/Claude/vm_bundles" \
  "$HOME/Library/Application Support/Claude/vm_bundles"/*.bundle

# ---------- large folders and files ----------
block info "Largest app data folders (over 2 GB)"
text "Delete the data inside the app, or uninstall it. Enter copies the path."
rows=$(du -sk "$HOME/Library/Application Support"/* "$HOME/Library/Containers"/* 2>"$errors" |
  sort -rn | awk '$1 > 2097152' | head -10 | size_rows)
unread
[ -z "$rows" ] || printf '%s\n' "$rows"

# Tools keep caches, AI models and disk images in hidden folders. ~/.cache and ~/.local/share are shared by many
# tools: their folders are listed one by one.
block info "Largest hidden folders and files in your home folder (over 1 GB)"
text "Tool data: caches, AI models, virtual machines, language versions. The Cleanup tab offers what is safe to clean; remove the rest with the tool it belongs to. Enter copies the path."
rows=$(for p in "$HOME"/.[!.]* "$HOME/.cache"/* "$HOME/.cache"/.[!.]* "$HOME/.local"/* "$HOME/.local/share"/*; do
    case "$p" in "$HOME/.Trash"|"$HOME/.cache"|"$HOME/.local"|"$HOME/.local/share") continue ;; esac
    [ -e "$p" ] && [ ! -L "$p" ] && printf '%s\0' "$p"
  done | xargs -0 du -sk 2>"$errors" | sort -rn | awk '$1 > 1048576' | head -15 | size_rows)
unread
[ -z "$rows" ] || printf '%s\n' "$rows"

# Hidden folders inside projects count too (.git, .venv); the ones right in the home folder are listed above.
block info "Files over 1 GB outside ~/Library"
text "Hidden folders of your home folder are in the list above. Enter copies the path."
rows=$(find "$HOME" \( -path "$HOME/Library" -o -path "$HOME/.*" -o -name node_modules \) -prune \
    -o -type f -size +1G -exec du -sk {} + 2>"$errors" |
  sort -rn | head -20 | size_rows)
unread
[ -z "$rows" ] || printf '%s\n' "$rows"
exit 0
