# 🍤 tmpura

A cleanup and maintenance for macOS. A TUI for humans, CLI for agents, headless mode for cron job.
Easy to add custom tasks or scan the system with your favourite fellow AI agent.

<!-- Placeholder: replace docs/screenshot.png with a real screenshot of the dashboard, same file name. -->
![The tmpura dashboard: cleanup tasks with their sizes](docs/screenshot.png)

## Install

Requires Node.js 22+ and macOS (Linux and Windows will follow: see the [FAQ](#faq)).

```sh
npm install -g tmpura
```

Or try without installing:

```sh
npx tmpura --dry-run
```

To run from source see [Development](#development)

## Use

```sh
tmpura                       # dashboard
tmpura --dry-run             # dashboard, deletes nothing
tmpura --headless            # no UI: scans, prints a report, cleans nothing
tmpura --headless --run      # no UI: cleans the recommended items, prints a report
tmpura --headless --level all --dry-run
tmpura -h                    # usage and paths (your tasks, logs, reports)
tmpura -v                    # version
tmpura update                # is there a newer version? prints how to update
tmpura upgrade               # installs it (npm install -g)
```

Without a terminal (cron, launchd, a pipe, an agent's shell) tmpura always runs headless, and it
cleans only with `--headless --run`; otherwise it scans and writes a report. `--run` does not combine
with `--dry-run`. Exit code: 0 = done,
1 = an item or a scan failed or was interrupted, or the report was not saved, 130 = cut short by a second Ctrl+C. The first Ctrl+C
(or SIGTERM) finishes the current item and writes the report; a second one ends the current item at
once (marked *interrupted*: it may be partly cleaned, and running it again is safe) and still writes
the report; a third one quits at once. A task that exceeds its time limit is ended the same way.
Without `--run`, or when nothing is selected (`--level none`), headless mode writes a scan-only
report: what was found, scan errors and the analysis.

**Upgrading from 0.4 or earlier:** `tmpura --headless` and plain `tmpura` in cron or launchd no longer
clean. Add `--headless --run` to those entries (see [Scheduling](#scheduling)).

**Scripts and agents.** Subcommands give the same data as JSON (`--json`, formats in
[JSON.md](JSON.md)), and a cleanup that can be reviewed before it runs:

```sh
tmpura scan --json                        # tasks, items, sizes per level
tmpura analyze --json                     # analysis findings
tmpura clean --select items.json --dry-run --json   # plan from [{"task", "id"}, …]
tmpura clean --plan 20261209-151101       # clean exactly what the plan lists
tmpura reports | report --last | log      # past runs and the daily log, also with --json
tmpura tasks --json                       # built-in and own tasks, which own task replaces a built-in one
tmpura task test my_task.sh --json        # check a task: syntax, meta, scan (never run)
```

An agent working for you finds its rules and workflow in [AGENT_GUIDE.md](AGENT_GUIDE.md) (path in
`tmpura -h`): scan, recommend, dry run, your approval, then the plan. See [Agents](#agents) to install
it as a skill.

**Plans.** Every dry run (dashboard, headless or `clean --select`) writes a plan of the items it would
clean and prints its id. `tmpura clean --plan <id>` cleans only those items: one that is gone, was
replaced by another file or folder (another inode) or is in use now is skipped, with the reason in the
report. A cache that only grew is the same item. A plan is valid for 24 hours.

**Updates.** The dashboard asks the npm registry for the latest version once a day and shows
`→ x.y.z available` in the header. The request sends no data; npm sees only your IP address, as with
any download.
Headless runs never go to the network; they mention an update the dashboard found, in the output and
the report. `"updateCheck": false` in the [config file](#config-file) or `TMPURA_NO_UPDATE_CHECK=1`
turns the automatic check off.

## Agents

The agent guide also comes as an Agent Skill, so a terminal agent (Claude Code, Codex, …) uses it when
you ask why your disk is full or to free up space, without being told where the guide is. tmpura itself
still has to be installed (`npm install -g tmpura`).

**Claude Code**, as a plugin from this repository:

```
/plugin marketplace add tomasgluchman/tmpura
/plugin install tmpura@tmpura
```

or `claude plugin marketplace add tomasgluchman/tmpura` and `claude plugin install tmpura@tmpura` in a
shell. Permission rules for `~/.claude/settings.json`, so that the commands that change nothing run
without asking and a real cleanup always asks:

```json
{
  "permissions": {
    "allow": [
      "Bash(tmpura -h)", "Bash(tmpura -v)",
      "Bash(tmpura scan *)", "Bash(tmpura analyze *)", "Bash(tmpura clean --select *)",
      "Bash(tmpura reports *)", "Bash(tmpura report *)", "Bash(tmpura log *)",
      "Bash(tmpura tasks *)", "Bash(tmpura task test *)"
    ],
    "ask": ["Bash(tmpura clean --plan *)", "Bash(tmpura *--run*)"]
  }
}
```

`clean --select` is always safe to allow: without `--dry-run` tmpura refuses it, and a real cleanup
needs `clean --plan`. An `ask` rule wins over a matching `allow` rule, so the cleanup asks even in modes
that approve other commands. `task test` runs the task's own `meta` and `scan`: allow it only if you
read the tasks your agent writes.

**Codex** (untested): copy the skill folder into your Codex skills, e.g.
`cp -R "$(npm root -g)/tmpura/skills/tmpura" ~/.codex/skills/`.

**Other agents:** point them to `skills/tmpura/SKILL.md` in the package (path in `tmpura -h`), or to
AGENT_GUIDE.md.

## What it does

**Cleanup** runs tasks, grouped into four sections:

- **Caches & logs:** package managers in one task (npm, npx, pnpm, Yarn, pip, uv, bun, Deno, Go, Cargo,
  Gradle, CocoaPods; Maven, Go modules and Yarn 2+ to review), VS Code, Claude, Chrome and Adobe caches,
  old logs.
- **Installations:** old Homebrew versions and downloads, old CLI versions, leftover Chrome copies,
  `node_modules` in projects untouched for 90+ days, Docker (leftover images, build cache), Xcode (build data,
  old device support, unavailable simulators), old test browsers (Playwright, Puppeteer, Cypress).
- **Installations to pick by hand:** old Docker images and stopped containers, old Node, Python and Rust
  versions, AI models (Ollama, Hugging Face, LM Studio). See [Levels and options](#levels-and-options).
- **Files:** the Trash, Downloads (installers after 7 days, other items after 90 days, moved to the Trash), Time Machine local snapshots.
- **System services:** restarting the Dock, Finder, menu bar and others, for when they misbehave. Audio
  and Bluetooth need `sudo`: when one is stuck, the Analysis gives you the command to run.

Each task lists its items with size and risk. Deleting is limited to your home folder, never follows
symlinks, and skips files that an app named by the task has open (*in use*). Right before a path is
cleaned, tmpura checks that it is still the one the scan found: a path that is gone or was replaced
in between is skipped. tmpura never asks for a
password, and no built-in task uses `sudo`. A command of your own task that needs root runs only if `sudo`
works without a password, otherwise the report lists it, with a warning, for you to run.

**Analysis** only shows findings and never changes anything: apps to quit or restart to free space, disk and memory use, heavy processes,
stuck audio or Bluetooth,
pending updates (macOS, Homebrew), third-party background items, developer leftovers (iOS
simulators, Docker images in use and volumes), virtual machines with their size and last use (UTM, Parallels, VMware Fusion, Docker
Desktop, Lima and Colima, Tart, Android emulators, Vagrant boxes, the Claude Cowork VM) and the largest
folders and files, hidden ones such as `~/.ollama` included. Each finding says how to reclaim the space, and `Enter` copies its command or path.

**No access.** macOS keeps apps out of folders such as Downloads, Desktop and the Trash until you allow it. tmpura
then shows *no access* instead of "nothing", and the first finding of the Analysis lists the folders. To allow
it, turn on your terminal in System Settings → Privacy & Security → Full Disk Access, then quit and reopen it.
An item tmpura can read only in part is never recommended. A scan that takes too long shows *timed out*: what it
found until then is listed, but no level selects it.

**Space that stays free, and space that does not.** `↻` marks caches that fill up again as you use the app or tool.
Everything else (old versions, leftovers) stays free. The confirmation before a run shows how much of the total is such caches. Items that go to the Trash take their
space until you empty it.

## Levels and options

| Level | Dashboard | Headless | Selects |
|---|---|---|---|
| None | `Ctrl+N` | `--level none` | nothing; headless only scans and analyzes |
| Recommended | `Ctrl+R` | `--run --level recommended` (default) | harmless items: caches, temp files, old versions. Selected after every scan. |
| All | `Ctrl+A` | `--run --level all` | also items to review first and options, but nothing marked *careful* |

**Careful** items are gone for good or slow to get back: AI models, language versions, old Docker images and
stopped containers. No level selects them. Open the task with `Enter`, read why each one may be safe to clean
and what you lose, and select it by hand; the confirmation names them again.

**Options** are deeper or forced variants of a task, shown as `└ [ ] also …` rows under it: for
example Homebrew "all downloads and every old version" (`--prune=all`), Homebrew "uninstall <formula>, a
dependency nothing needs now" (one option per formula `brew autoremove` would remove), or the Go module cache. You want them only sometimes, so the
recommended level never selects them; `All` does. Check the selection before you run
`--headless --run --level all`.

## Keys

| Where | Key | Action |
|---|---|---|
| everywhere | `Tab` | switch Cleanup / Analysis |
| | `r` | scan and analyze again |
| | `q`, `Ctrl+C` | quit |
| all lists | `↑` `↓` `PgUp` `PgDn` `Home` `End` | move |
| task list | `n` / `p` | next / previous section |
| | `h` | show or hide tasks with nothing to clean |
| | `space`, `x` | select the task or option |
| | `Enter`, `→` | open the task's items |
| | `Ctrl+A` / `Ctrl+R` / `Ctrl+N` | select all / recommended / none (once the scan is done, as every selection) |
| | `Ctrl+E` | run (after a confirmation: `Enter` run, `Esc` cancel, `T` thin Time Machine snapshots too) |
| | `↓` past the last task, `Enter` | the same through the **Run** button |
| item list | `space`, `x` | select the item |
| | `Ctrl+A` / `Ctrl+R` / `Ctrl+N` | apply to the shown items |
| | `s` | sort by size, name, created |
| | `f` / `d` | minimum size / created more than N days ago |
| | `/` | filter by name (`Enter` keep, `Esc` clear) |
| | `Esc`, `←` | back |
| while running | `↑` `↓` `PgUp` `PgDn` | scroll the log |
| | `Esc`, `Ctrl+C` | stop after the current item (confirm with `Enter`) |
| after the run | `←` `→`, `Enter` | `OK` (back to the list) or `Open report` |
| Analysis | `→` `←` (or `n` / `p`) | next / previous finding |
| | `↑` `↓`, `Enter` | move, copy the command or path |

`Ctrl+Enter` and `Cmd+Enter` also run, in terminals with the kitty keyboard protocol (Ghostty, kitty,
WezTerm, iTerm2 with the setting on).

## Logs and reports

- **Report:** every run, dry runs and headless runs included, saves a report to
  `~/Library/Logs/tmpura/reports/`, as text and as JSON with the same data. It holds the date, user,
  host and system, how the run was started (dashboard, headless, CLI) and its plan, a summary
  (selected, cleaned, failed, skipped, free space before and after), failures, commands that need
  sudo, every item with its size, status and risk, and the full log. The dashboard offers to open it
  when the run ends. A dry run also writes its plan there. `tmpura reports` lists them.
- **Daily log:** real runs append to `~/Library/Logs/tmpura/YYYY-MM-DD.log`.
- **How long they are kept:** the task "Logs older than 30 days" cleans tmpura's own logs and reports too. It is
  recommended, so copy a report you want to keep.

The report gives two numbers: what was cleaned (the sizes from the scan) and how free space changed.
When clearly less space came free than was cleaned, the log and the report say why (see the
[FAQ](#faq)).

## Config file

`~/.config/tmpura/config.json` (`$XDG_CONFIG_HOME/tmpura/` when set) is optional; `tmpura -h` prints
its path and the settings in effect.

```json
{"updateCheck": false, "tasksDir": "~/dotfiles/tmpura-tasks"}
```

- `updateCheck` (default `true`): `false` turns off the dashboard's daily update check.
  `TMPURA_NO_UPDATE_CHECK=1` does the same and wins when set; `tmpura update` always checks.
- `tasksDir` (default `~/.config/tmpura/tasks`): the folder of [your own tasks](#your-own-tasks),
  for example one kept in a dotfiles repo. `~` is expanded.

An invalid file (bad JSON, an unknown key, a wrong type) is reported with the file and the key, and
tmpura runs with the defaults.

## Scheduling

cron and launchd do not load your shell profile, so nvm and the PATH it sets are missing. Give the
job the folder that holds both `node` and `tmpura`, as printed by
`dirname "$(command -v tmpura)"`, for example `/Users/you/.nvm/versions/node/v22.12.0/bin`.

crontab (`crontab -e`), every Monday at 9:00:

```
PATH=/Users/you/.nvm/versions/node/v22.12.0/bin:/usr/bin:/bin:/usr/sbin:/sbin
0 9 * * 1  tmpura --headless --run >/dev/null 2>&1
```

launchd, `~/Library/LaunchAgents/tmpura.plist`, loaded with
`launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/tmpura.plist`:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>tmpura</string>
  <key>ProgramArguments</key>
  <array><string>/Users/you/.nvm/versions/node/v22.12.0/bin/tmpura</string><string>--headless</string><string>--run</string></array>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>/Users/you/.nvm/versions/node/v22.12.0/bin:/usr/bin:/bin:/usr/sbin:/sbin</string></dict>
  <key>StartCalendarInterval</key>
  <dict><key>Weekday</key><integer>1</integer><key>Hour</key><integer>9</integer><key>Minute</key><integer>0</integer></dict>
</dict>
</plist>
```

The report of each run is in `~/Library/Logs/tmpura/reports/`. macOS may block a scheduled job from
the Trash and Downloads unless the job has Full Disk Access (System Settings → Privacy & Security).

## Your own tasks

Something only your machine piles up (a tool's temp files, an app's cache, old exports)? Put one bash
file in your task folder, `~/.config/tmpura/tasks/` unless the [config file](#config-file) sets
`tasksDir`. tmpura loads it at start next to the built-in tasks, with sizes,
selection, in-use protection and reports. Updates never touch the folder. A file named like a
built-in task replaces it.

```sh
#!/bin/bash
TITLE="Yarn cache"
RECOMMENDED=yes
COMMAND="yarn cache clean"
scan() { command -v yarn >/dev/null || return 0; item_cmd "$(dir_kb "$(yarn cache dir)")"; }
run_cmd() { yarn cache clean; }
. "$TMPURA_LIB/task.sh"
```

[TASKS.md](TASKS.md) has more examples, the rules and how to test a task. A coding agent can write
one for you: ask it to "create a tmpura task for …" and point it to TASKS.md, which has a section for
agents.

## FAQ

**Why did less space come free than was cleaned?**
Often because of Time Machine local snapshots: they can keep a copy of the deleted files, so the
space comes free as macOS removes them, usually within a day. Items moved to the Trash (old
downloads) take their space until it is emptied. When the scan finds snapshots, the
confirmation says so before the run, and `T` adds the task "Time Machine: thin local snapshots",
which then runs after the other tasks and frees the space at once (you lose the local hourly
versions; backups on the Time Machine disk stay). The report shows how much is not free yet and the
possible causes: tmpura cannot measure what each one holds. Growing swap and other apps writing to
the disk also hide freed space; tmpura names them when it sees them.

**What can tmpura delete?**
Only items you selected, or the recommended ones with `--headless --run`. Paths must be at least two levels
below your home folder, symlinks and `..` are refused, and so is any folder that leads outside your
home through a symlink. Homebrew runs with `HOMEBREW_NO_AUTOREMOVE=1`, so it never uninstalls
packages you did not select. Use `--dry-run` to see what would happen.

**Is a dry run completely safe?**
It deletes nothing, but it still runs each task's scan, which is ordinary bash run with your
permissions. Add only tasks you trust.

**What does "in use" mean?**
A task can name an app (`BLOCKED_BY`). Files that app has open are never touched: deleting them would
not free the space until the app closes them, and the app could fail. Other items of the same task
can still be cleaned while the app runs.

**What does "Quit or restart apps to free …" mean?**
Some space comes free only when an app closes. The list names apps that hold at least 200 MB: *quit it*
means that tmpura can clean its files once it is closed, *restart it* that the space comes free by itself
(deleted files the app still holds open, or old files it removes when it starts). `~` marks a rough size.
tmpura never quits an app.

**An item failed with "needs sudo". What now?**
It comes from a task of your own (`needs_sudo`): the report lists the command and its warning. Run it yourself in a terminal if you want it.

**Does it work on Linux or Windows?**
Not yet: it is built and tested on macOS, and npm installs it only there. Tasks declare their
platforms (`OS=darwin`), and the cross-platform ones (npm, uv, bun, Go, pip, Homebrew) may already
work on Linux; Linux still needs its own tasks, an analysis script (`lib/analyze-linux.sh`) and a test
of the whole package before it is listed again. On Windows the bash tasks need Git Bash or WSL.

## Development

```sh
git clone https://github.com/tomasgluchman/tmpura.git && cd tmpura
npm install                   # also builds dist/
npm link                      # puts `tmpura` on PATH, pointing to this folder
npm run dev -- --dry-run      # run from source (tsx)
npm run typecheck
npm test                      # regression tests (macOS)
npm run build                 # dist/, used by the `tmpura` bin
```

`src/engine.ts` loads, scans and runs tasks and writes reports; `src/dashboard.tsx` is the Ink UI;
`src/headless.ts` is the mode without UI; `src/cli.ts` the subcommands; `src/plan.ts` plans;
`src/tasks.ts` lists, tests, writes and deletes task files for agents; `src/config.ts` the config file. Each task is a small bash script in `tasks/`; the protocol, variables and helpers
are documented in [`lib/task.sh`](lib/task.sh).

`npm test` runs the regression tests in `test/` (Node's test runner, macOS only). They guard the
safeguards (path identity, plans, in-use protection, `safe_rm`) and the JSON output. Each test runs its
own copy of tmpura in a temporary folder with its own HOME and harmless fixture tasks: the built-in
tasks and your files are never touched. How a test case is set up: `test/support/case.mjs`.
