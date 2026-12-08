# tmpura

Regular cleanup and maintenance for macOS. A full-screen terminal dashboard shows what can be cleaned,
how big it is and how risky, and lets you pick items one by one. A headless mode runs the same cleanup
from cron or launchd. Your own cleanup tasks for things only your machine has are one small bash file
each.

## Install

Requires Node.js 22+ and macOS (Linux and Windows: see [Platforms](#platforms)).

```sh
npm install -g tmpura
```

From source:

```sh
git clone https://github.com/tomasgluchman/tmpura.git && cd tmpura
npm install          # also builds dist/
npm link             # puts `tmpura` on PATH
```

## Use

```sh
tmpura                       # dashboard
tmpura --dry-run             # dashboard, deletes nothing
tmpura --headless            # no UI: cleans recommended items, prints a report
tmpura --headless --level all --dry-run
```

`--level` selects what headless mode cleans: `none` (report only), `recommended` (default) or `all`.
Without a terminal (cron, launchd, a pipe) tmpura always runs headless. The exit code is 1 when an item
or a scan failed, 130 when interrupted. The first Ctrl+C (or SIGTERM) finishes the current item and writes
the report; a second one quits at once.
Log: `~/Library/Logs/tmpura/YYYY-MM-DD.log`.

## Your own tasks

Something only your machine piles up (a tool's temp files, an app's cache, old exports)? Write a
task for it: one bash file in `~/.config/tmpura/tasks/`. tmpura loads it at start next to the
built-in tasks, with sizes, selection, in-use protection and reports; updates never touch the
folder. A file named like a built-in task replaces it.

```sh
#!/bin/bash
TITLE="Yarn cache"
RECOMMENDED=yes
COMMAND="yarn cache clean"
scan() { command -v yarn >/dev/null && item_cmd "$(dir_kb "$(yarn cache dir)")"; }
run_cmd() { yarn cache clean; }
. "$TMPURA_LIB/task.sh"
```

[TASKS.md](TASKS.md) has more examples, the rules and how to test a task; `tmpura -h` prints the
paths. A coding agent can write tasks for you: ask it to "create a tmpura task for …" and point it
to TASKS.md, which has a section for agents.

### Dashboard

Two tabs, switched with **Tab**:

- **Cleanup**: tasks grouped into *Caches & logs*, *Installations*, *Files* and *System services*.
  Recommended items (caches, temp files, old versions, harmless to delete) are selected after the scan.
  The total size of the selection updates as you select. Some tasks offer options, shown as
  `└ [ ] also …` rows under the task: a deeper or forced clean you want only sometimes (e.g.
  Homebrew: all downloads, or unneeded dependencies). An option runs only when you select it;
  `Ctrl+R` never selects it, `Ctrl+A` does.
  - `↑↓` move, `space` or `x` select a task, `Enter` open its items
  - `Ctrl+A` / `Ctrl+R` / `Ctrl+N` select all / recommended / none
  - `Ctrl+E` or the **Run** button run, after a confirmation (`Enter` run, `Esc` cancel). The
    button sits in the bottom panel: `↓` past the last task (or `PgDn`) focuses it, `Enter` presses
    it. `Ctrl+Enter` and `Cmd+Enter` work too in terminals with the kitty keyboard protocol
    (Ghostty, kitty, WezTerm, iTerm2 with the setting on).
  - `r` scan and analyze again, `q` quit
  - In the item list: `space` or `x` select, `Ctrl+A` / `Ctrl+R` / `Ctrl+N` apply to the shown
    items, `s` sort (size, name, created), `f` minimum size, `d` created more than N days ago,
    `/` filter by name, `Esc` back
- **Analysis**: findings tmpura does not act on: disk and memory bars, processes, updates,
  background items, developer leftovers, large folders and files. `↑↓` move, `Enter` copies the
  command, path or `kill <pid>`, `r` refresh.

While cleaning, the run log takes most of the screen: the current task and item, the space freed
(measured as the change of free disk space) against the expected size, and each item's result with
its expected size and the measured change. `↑↓` / `PgUp` / `PgDn` scroll it. `Esc` or `Ctrl+C` asks
to stop: the item in progress finishes, the rest is skipped and stays selected. The progress bar at
the bottom estimates progress by size; items of unknown size count as an average one.

When the run ends, a result panel shows the items (selected, cleaned, failed, skipped), the
expected size, the measured free space before and after, the time, and where the report is saved,
with `OK` (back to the list) and `Open report` (opens it in the default app); `←→` choose, `Enter`
presses.

If clearly less space was freed than expected, tmpura says why in the log, the panel and the
report. Most often it is Time Machine local snapshots: they still hold deleted files, so the space
returns only when they expire (within 24 h) or after the task "Time Machine: thin local snapshots".
Growing swap and other apps writing to the disk also hide freed space.

Every run, headless ones included, saves a text report to `~/Library/Logs/tmpura/reports/`: date,
user, host, system, mode, a summary (selected, cleaned, failed, skipped, free space before and
after), failures, commands that need sudo, and the full log.

### Commands that need root

tmpura never asks for a password. A task that needs root (restarting audio or Bluetooth) runs its
command only if `sudo` works without one; otherwise the item fails and the report lists the command
with a warning, for you to run in a terminal.

### Items in use

A task can name an app (`BLOCKED_BY`). Files that app has open, as reported by `lsof`, are marked
*in use* and never touched. Other items of the same task can still be cleaned while the app runs.
Deleting an open file would not free its space until the app closes it, and the app could fail.

## Tasks

Each task is a small bash script: built-in ones in `tasks/`, yours in `~/.config/tmpura/tasks/`. It
describes itself, lists its items with size and risk, and cleans the items it is given, one at a
time, reporting each result. Writing one: [TASKS.md](TASKS.md). The protocol, variables and helpers
are documented in [`lib/task.sh`](lib/task.sh).

Deletion goes only through `safe_rm`: paths at least two levels below `$HOME`, no symlinks, no `..`,
and no folder on the way that is a symlink leading outside `$HOME` (such items fail with "refused").
Homebrew runs with `HOMEBREW_NO_AUTOREMOVE=1`, so it never uninstalls packages nobody selected.

Tasks are ordinary bash run with your permissions, also in a dry run (`meta` and `scan`): only add
tasks you trust.

## Platforms

Built and tested on macOS. Tasks declare their platforms (`OS=darwin`) and the engine skips the
others; the analysis script is chosen per platform (`lib/analyze-<platform>.sh`).

- **Linux**: needs Linux tasks (e.g. `~/.cache`, the XDG Trash, `journalctl --vacuum-time`) and
  `lib/analyze-linux.sh`. The cross-platform tasks (npm, uv, bun, Go, pip, Homebrew) already run.
- **Windows**: the tasks are bash scripts, so they need Git Bash or WSL, or PowerShell versions of
  the tasks plus support for `.ps1` files in the engine.

## Development

```sh
npm run dev -- --dry-run      # run from source (tsx)
npm run typecheck
npm run build                 # dist/, used by the `tmpura` bin
```

`src/engine.ts` loads, scans and runs tasks; `src/dashboard.tsx` is the Ink UI; `src/headless.ts`
is the mode without UI.
