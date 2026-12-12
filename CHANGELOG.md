# Changelog

What changed for users, newest first. The version policy is in RELEASING.md.

## 0.5.0 (unreleased)

### Breaking

- **Headless runs clean only with `--run`.** `tmpura --headless` and plain `tmpura` without a terminal
  (cron, launchd, a pipe, an agent's shell) now scan and write a report, and clean nothing. Change
  your cron and launchd entries to `tmpura --headless --run` (with `--level all` if you used it). This
  also means that piping plain `tmpura` (`tmpura | less`) no longer cleans.
- **Plans made before the upgrade are refused** (exit 3): a plan now records the code of its tasks,
  and is refused when tmpura or a task changed since the dry run. Make a new dry run.
- **Homebrew's unneeded dependencies are offered one by one** (`uninstall <formula>`) instead of one
  `brew autoremove` option, and a plan uninstalls only the formulae it lists.
- **npm installs tmpura only on macOS.** Linux was listed but never tested.
- In JSON reports, `summary.free.heldKb` is now `notFreeKb` (see below).

### Fixes

- A real cleanup runs exactly what was approved: a Homebrew plan no longer removes formulae that
  became unneeded after the dry run, and a changed or replaced task voids the plan.
- Scan errors are reported: a task whose scan fails, prints lines that break the task protocol, or has
  invalid settings shows an error in the dashboard, the report and `tmpura task test`, instead of
  looking empty. Built-in tasks no longer end their scan with an error when their tool is missing.
- Codex runtimes are kept while Codex runs (it loads them only when needed, so it never held them
  open).
- When less space comes free than was cleaned, the report gives the gap and its possible causes
  (Time Machine snapshots, the Trash, swap, other apps) instead of blaming the snapshots for all of it.
- `clean --select` refuses a task that does not exist (exit 2), writes no plan when nothing can be
  cleaned, and reads large selections from stdin (it failed over ~600 items).
- A headless run whose report could not be saved exits 1.
- The Claude app cache task skips the `Cache` symlink.
- `clean` loads only the tasks it needs, and large selections are faster.

### New

- Time Machine local snapshots: the dashboard says before a run that they will keep what it deletes,
  and `T` adds thinning them, which then runs last.
- The agent guide as an Agent Skill and a Claude Code plugin (`/plugin marketplace add
  tomasgluchman/tmpura`), with suggested permission rules (README: Agents). The plugin updates with
  each tmpura release, so its guide matches the tmpura you install.
- Every built-in task has a risk note. Tasks can set `BLOCKED_ALL=yes` and use `skip_item` (TASKS.md).
- An own task written through the task tools is tested first and activated only when it passes.

## 0.4.0

- Config file `~/.config/tmpura/config.json`: `updateCheck` and `tasksDir`.
- Task tools for agents: `tmpura tasks`, `tmpura task test`, and writing and deleting own tasks.
- AGENT_GUIDE.md, a guide for agents that use tmpura for you.

## 0.3.0

- Subcommands for scripts and agents, with `--json`: `scan`, `analyze`, `clean`, `reports`, `report`,
  `log` (formats in JSON.md).
- Dry runs write a plan; `tmpura clean --plan <id>` cleans exactly its items, and refuses a plan that
  is unknown, invalid or expired.
- JSON reports next to the text ones; a scan-only report when nothing is selected.
- Items cut short by Stop or a timeout are marked interrupted.

## 0.2.0

- Update check: the dashboard looks for a newer version once a day; `tmpura update` and
  `tmpura upgrade`. `TMPURA_NO_UPDATE_CHECK=1` turns the automatic check off.
- New task: Claude app cache.
- Analysis of virtual machines (UTM, Parallels, VMware Fusion, Docker Desktop, Lima/Colima, Tart,
  Android emulators, Vagrant, the Claude Cowork VM).
- The version in the dashboard header, and `-v` / `--version`.

## 0.1.0

First release: the dashboard, selection levels and options, headless mode with a report for every run,
explanations when less space came free than expected, commands that need root listed for you to run,
and your own tasks in `~/.config/tmpura/tasks/`.
