# tmpura: guide for agents

For an AI agent that works with tmpura for a user: find what takes disk space, recommend a cleanup,
make a plan, and run it only after the user approved it. `tmpura -h` prints where this guide, the
JSON formats (JSON.md), the task guide (TASKS.md) and the reports are.

## Safety rules

- **Never run `tmpura` without a subcommand, and never `tmpura --headless`, unless the user asked
  for exactly that.** Without a terminal (your shell is not one), plain `tmpura` runs headless and
  cleans the recommended items for real. Use the subcommands below.
- **A real cleanup only runs a plan the user approved**: `tmpura clean --plan <id>`, after the user
  has seen that plan's items and said yes in this conversation. No plan, no approval, no run.
- **Commands that need root** (`sudo …` in a report or a finding) go to the user, with their
  warning. Never run them yourself.
- **Commands in analysis findings** (`kill <pid>`, `brew upgrade`, deleting a VM) are the user's
  call. Show them; do not run them.
- `scan`, `analyze`, `reports`, `report`, `log`, `tasks` and `task test` change nothing. A dry run
  (`clean --select … --dry-run`) deletes nothing; it writes a report and a plan.

## Workflow

1. **Scan.** `tmpura scan --json` (seconds to 2 minutes; progress on stderr). Add
   `tmpura analyze --json` when the user asks why the disk is full or what else takes space; it is
   the slow one (often over a minute).
2. **Interpret.** Read the tasks and items (see "Reading a scan"). Sum up per task, biggest first.
3. **Propose.** Recommend items by the rules in "What to recommend". Say what each frees and what is
   lost.
4. **Dry run.** Put the items the user agreed to in a selection, a JSON array of `{"task", "id"}`
   taken from the scan's `tasks[].id` and `tasks[].items[].id`, and make a plan:

   ```sh
   echo '[{"task": "npm_cache", "id": "@"}, {"task": "uv_cache", "id": "@"}]' \
     | tmpura clean --select - --dry-run --json
   ```

   The dry run scans the selected tasks again and prints its report: `plan.created.id` is the plan
   id (the report has the same id), `items[]` what would be cleaned (`status: "ok"`) or is skipped
   (`skipped`, with `reason`: in use, not found, no such task), `summary.cleaned` the items and
   expected kB. A selection that is not valid JSON exits with `2` and prints nothing on stdout.
5. **Approval.** Show the plan to the user, with the sizes from the dry-run report (they can differ
   from the scan): every item with its size and risk, the skipped items with their reason, the
   total, and the plan id. If the scan has an item in task `tm_snapshots`, Time Machine local
   snapshots keep a copy of what is deleted: tell the user the space comes free only as macOS
   removes them (usually within a day), unless they also select that item (it runs last; they lose
   the local hourly versions). Ask for a yes. Changing the selection means a new dry run and a new plan.
   A plan in which nothing would be cleaned (`summary.cleaned.items` is `0`) is not worth showing:
   tell the user why the items were skipped.
6. **Run the plan.** `tmpura clean --plan <id> --json`. It scans the plan's tasks again and cleans
   only the plan's items. An item that is gone, was replaced by another file or folder, or is in use
   now is skipped with the reason. A plan is valid for 24 hours; exit code `3` means it was refused
   (unknown, invalid or expired): make a new dry run.
7. **Read the report.** The run prints its JSON report; later, read it with
   `tmpura report <id> --json` (not `--last`: another run, e.g. a cron job, may have come after).
   Tell the user what was cleaned and freed, what failed or was skipped and why, the `sudo`
   commands, and `lowFreed` when less space came free than expected.

Exit codes: `0` ok; `1` a scan or an item failed, or a selected task does not exist (read the
report: the run itself completed); `2` wrong usage or an invalid selection; `3` plan refused; `130`
cut short. The text on stderr is progress for humans (an unknown size shows there as `0 kB`); use
the JSON on stdout.

## Reading a scan

`tmpura scan --json` (full format: JSON.md):

- `freeKb`: free space now. `system`, `host`, `tmpura`: the machine and the version.
- `tasks[]`: one per cleanup task, with `id`, `title`, `section`, `recommended`, `riskNote`,
  `command`, `blockedBy`, `error`, `notes` and `items`. `section` groups them: `caches`, `installs`
  (old versions, stale `node_modules`), `files` (Trash, old Downloads, Time
  Machine local snapshots) and `services`.
- `services` tasks restart a system service (Dock, Finder, menu bar, audio, …). They offer an item
  only when tmpura sees the service misbehave (e.g. the Dock using a lot of CPU); it may be
  recommended then. It fixes a stuck service and frees no space.
- `recommended` (task and item): harmless to delete, recreated when needed (caches, temp files, old
  versions). `false` means the user decides: documents, downloads, snapshots.
- `riskNote`: what the user loses or notices, for the whole task (it may also describe the task's
  options). Pass on the part that applies to the items you propose. Empty means nothing beyond the
  deleted data, which for a recommended item is recreated when needed.
- `items[].id`: a path, `@` (the task's `command`) or `@<name>` (an **option**, `option: true`: a
  deeper or forced variant, e.g. every old Homebrew version). `items[].label`, when not empty, is the
  text to show instead of the id (options always have one).
- `items[].kb`: size in kB. `null` means unknown (tmpura cannot measure what a command frees): say
  "unknown size", do not guess, and leave it out of totals. `0` is an empty cache folder: harmless,
  include it or not.
- `blockedBy`: the app (a `pgrep` pattern) whose open files the task never touches.
  `items[].inUse` names that app when it has the item open now: it will not be cleaned, and the user
  can quit the app and scan again. `inUse: null` means the app does not have that item open (the
  app may still run); tmpura checks again right before cleaning each item.
- `error` on a task: its scan failed and its items may be incomplete. Mention it; do not select from
  it.
- `notes`: remarks of the scan worth passing on, e.g. "cannot read the Trash (the terminal lacks
  Full Disk Access)": tell the user that granting Full Disk Access to the terminal app (System
  Settings → Privacy & Security) lets tmpura see it.
- `estimate.recommended` and `estimate.all`: items and kB at each level; `unknownSize` counts the
  items of unknown size. `recommended` takes the recommended items that are not in use and not
  options, from tasks whose scan did not fail (services included, when they offer an item); `all`
  every item that is not in use.

`tmpura analyze --json` gives `findings[]`:

- `level` (`warn` or `info`), `title`, `text` (a list of paragraphs).
- `command`: a command the user may run; `rows[]`: `label` (what to show), `value` (a path or a
  command), `kind` (`path` or `command`) and `pid` for a process.
- `bars[]`: how the disk or memory is divided (`segments` with `label`, `kb`, `color`).
- They cover disk and memory, heavy processes, pending updates, developer leftovers, virtual
  machines and the largest folders: where space goes beyond the tasks. tmpura never acts on them,
  and some commands are destructive (`rm -rf …`, `sudo shutdown -r now`, `kill`): show them with what
  they do, never run them.
- The text was written for the dashboard: ignore remarks about keys ("Enter copies …").

## What to recommend

- **On your own:** recommended items that are not in use and not options, in the sections `caches`
  and `installs`.
- **Only when the user asks for it explicitly:** options, items that are not recommended (old
  Downloads, the Trash, Time Machine snapshots, `node_modules` of old projects), the
  level `all`, and `services` items (mention one when the scan offers it, and say
  it only restarts the service).
- **Explaining:** sizes in MB or GB ("npm cache, 1.2 GB, npm downloads it again when needed"). Say
  what comes back by itself and what is gone for good. Mention items of unknown size and items in
  use separately, without adding them to the total.

## Reading a report

`tmpura clean … --json` and `tmpura report [<id>|--last] --json` (format: JSON.md; list, newest
first: `tmpura reports --json`):

- `id` (the same as its plan's), `started`, `finished`, `startedBy` (`via`: `dashboard`,
  `headless`, `cli`), `dryRun`, `scanOnly` (a headless run that selected nothing).
- `plan.executed`: the plan this run ran; `plan.created`: `{id, file}` of the plan a dry run wrote.
- `summary`: `items` (a number), `expectedKb`, `cleaned` and `recommended` (each `{items,
  expectedKb}`; in a dry run `cleaned` means "would be cleaned"), `failed`, `skipped`, `interrupted`
  (numbers), `stoppedByUser`, and `free` (`beforeKb`, `afterKb`, `freedKb`: the measured change of
  free space, `0` in a dry run; `heldKb`: cleaned but not free yet because Time Machine local
  snapshots keep it, `null` when they do not). Report what was cleaned and the change of free space
  as two numbers; never call the cleaned size "freed".
- `items[]`: `task`, `taskTitle`, `id`, `name` (the text to show: the command or the path),
  `recommended`, `riskNote`, `status` (`ok`: cleaned, or would be in a dry run; `failed`, `skipped`,
  `interrupted`), `reason`, `expectedKb` and `freedKb` (`null` when it did not run, as in a dry
  run; noisy, do not report it per item). `interrupted` means the item may be partly cleaned;
  running it again is safe.
- `sudo[]`: `command` and `warning` for the user to run themselves.
- `lowFreed[]`: why less space came free than the items' size. Usually Time Machine local snapshots
  keep the deleted files (the space comes free as macOS removes them, usually within a day, or after
  the task "Time Machine: thin local snapshots"), swap grew, or other apps wrote to the disk
  meanwhile. Pass the reasons on in plain words.
- `scanErrors[]`: tasks whose scan failed. `findings`: the analysis, in a scan-only report.

## Own tasks

When the user wants tmpura to clean something it does not know yet, write a task for them. Follow
"For agents: creating a task for a user" in TASKS.md. In short: `tmpura tasks --json` shows the
existing tasks; write `<what>.sh` into the user's task folder from `tmpura -h`; check it with
`tmpura task test <file> --json` (never calls `run`); show the user the whole script, because its
`scan` runs as bash on every start; never run the task's `run` yourself.

## Files and formats

- `tmpura -h`: paths (config file, task folder, task base `lib/task.sh`, built-in tasks, logs and
  reports, JSON.md, TASKS.md, this guide) and the settings in effect.
- JSON.md: every JSON document (`scan`, `analysis`, selection, plan, report, `reports`, `log`,
  `tasks`, `task-test`), with `schema` (now `1`) and `kind`.
- Reports and plans: `~/Library/Logs/tmpura/reports/tmpura-<id>.{txt,json,plan.json}`.
