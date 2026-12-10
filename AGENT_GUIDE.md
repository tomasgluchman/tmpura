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

1. **Scan.** `tmpura scan --json` (1–2 minutes; progress on stderr). Add `tmpura analyze --json`
   when the user asks why the disk is full or what else takes space.
2. **Interpret.** Read the tasks and items (see "Reading a scan"). Sum up per task, biggest first.
3. **Propose.** Recommend items by the rules in "What to recommend". Say what each frees, what is
   lost, and the risk note.
4. **Dry run.** Put the items the user agreed to in a selection and make a plan:

   ```sh
   echo '[{"task": "npm_cache", "id": "@"}, {"task": "uv_cache", "id": "@"}]' \
     | tmpura clean --select - --dry-run --json
   ```

   The output is a dry-run report: `plan.created.id` is the plan id, `items` what would be cleaned
   (`status: "ok"`) or skipped (`skipped`, with `reason`), `summary.cleaned.expectedKb` the expected
   space.
5. **Approval.** Show the plan to the user: every item with size and risk note, the total, the plan
   id. Ask for a yes. Changing the selection means a new dry run and a new plan.
6. **Run the plan.** `tmpura clean --plan <id> --json`. It scans the plan's tasks again and cleans
   only the plan's items. An item that is gone, was replaced by another file or folder, or is in use
   now is skipped with the reason. A plan is valid for 24 hours; exit code `3` means it was refused
   (unknown, invalid or expired): make a new dry run.
7. **Read the report.** The run prints its JSON report (also later: `tmpura report --last --json`).
   Tell the user what was cleaned and freed, what failed or was skipped and why, the `sudo`
   commands, and `lowFreed` when less space came free than expected.

Exit codes: `0` ok, `1` a scan or an item failed, `2` wrong usage, `3` plan refused, `130` cut short.

## Reading a scan

`tmpura scan --json` (full format: JSON.md):

- `tasks[]`: one per cleanup task. `section` groups them: `caches`, `installs` (old versions,
  stale `node_modules`), `files` (Trash, old Downloads, Time Machine local snapshots) and `services`
  (restarting the Dock, Finder, audio and others: a fix for a misbehaving service, not a cleanup).
- `recommended` (task and item): harmless to delete, recreated when needed (caches, temp files, old
  versions). `false` means the user decides: documents, downloads, snapshots.
- `riskNote`: what the user loses or notices. Always pass it on.
- `items[].id`: a path, `@` (the task's command, shown as `command`) or `@<name>` (an **option**,
  `option: true`: a deeper or forced variant, e.g. every old Homebrew version).
- `items[].kb`: size in kB; `null` means unknown (tmpura cannot measure what the command frees). Say
  "unknown size", do not guess.
- `items[].inUse`: the app that has it open. It will not be cleaned; the user can quit the app and
  scan again.
- `error` on a task: its scan failed and its items may be incomplete. Mention it; do not select from
  it.
- `notes`: remarks of the scan worth passing on.
- `estimate.recommended` and `estimate.all`: items and kB at each level (`unknownSize` counts the
  items of unknown size). `freeKb`: free space now.

`tmpura analyze --json` gives `findings[]`: `level` (`warn` or `info`), `title`, `text`
(explanation), `command` and `rows` (paths or commands, with `kind`). They cover disk and memory,
heavy processes, pending updates, developer leftovers, virtual machines and the largest folders.
tmpura never acts on them; they explain where space goes beyond the tasks.

## What to recommend

- **On your own:** recommended items that are not in use and not options, in the sections `caches`
  and `installs`. `estimate.recommended` counts these plus the recommended `services` tasks
  (restarting the Dock and the menu bar), which you leave out unless asked.
- **Only when the user asks for it explicitly:** options, items that are not recommended (old
  Downloads, the Trash, Time Machine snapshots, `node_modules` of old projects), the level `all`,
  and `services` tasks (only for the problem they fix, e.g. "the Dock is stuck").
- **Explaining:** sizes in MB or GB ("npm cache, 1.2 GB, npm downloads it again when needed"). Say
  what comes back by itself and what is gone for good (the risk note). Mention items of unknown size
  and items in use separately, without adding them to the total.

## Reading a report

`tmpura clean … --json` and `tmpura report [<id>|--last] --json` (format: JSON.md; list:
`tmpura reports --json`):

- `dryRun`, `plan.executed` (the plan this run ran) and `plan.created` (the plan a dry run wrote).
- `summary`: `items`, `cleaned` (a dry run: would be cleaned), `failed`, `skipped`, `interrupted`,
  and `free.freedKb`, the measured change of free space.
- `items[]`: `status` (`ok`, `failed`, `skipped`, `interrupted`), `reason`, `expectedKb`,
  `freedKb`. `interrupted` means the item may be partly cleaned; running it again is safe.
- `sudo[]`: `command` and `warning` for the user to run themselves.
- `lowFreed[]`: why less space came free than the items' size. Usually Time Machine local snapshots
  still hold the deleted files (the space returns within 24 hours, or after the task "Time Machine:
  thin local snapshots"), swap grew, or other apps wrote to the disk meanwhile. Pass the reasons on
  in plain words.
- `scanErrors[]`: tasks whose scan failed.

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
