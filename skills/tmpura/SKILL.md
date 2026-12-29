---
name: tmpura
description: Find what takes disk space on a Mac and clean it up safely with the tmpura CLI (caches, old versions, downloads, Time Machine snapshots). Use when the user asks why the disk is full, how to free up space, or to clean caches, and whenever they mention tmpura.
---

# tmpura: guide for agents

For an AI agent that works with tmpura for a user: find what takes disk space, recommend a cleanup,
make a plan, and run it only after the user approved it. `tmpura -h` prints where this guide, the
JSON formats (JSON.md), the task guide (TASKS.md) and the reports are.

tmpura runs on macOS with Node.js 22+. When `tmpura -v` fails, it is not installed: ask the user
before you install it with `npm install -g tmpura`.

## Safety rules

- **Never run `tmpura --headless --run` unless the user asked for exactly that.** It cleans the
  recommended items (with `--level all`, every item) without a plan. Plain `tmpura` and
  `tmpura --headless` only scan when your shell is not a terminal, but they are not the way to work
  either: use the subcommands below.
- **A real cleanup only runs a plan the user approved**: `tmpura clean --plan <id>`, after the user
  has seen that plan's items and said yes in this conversation, or chose "Clean now" for exactly
  the items you showed them (step 3). No plan, no approval, no run.
- **Commands that need root** (`sudo …` in a report or a finding) go to the user, with their
  warning. Never run them yourself.
- **Commands in analysis findings** (`kill <pid>`, `brew upgrade`, deleting a VM) are the user's
  call. Show them; do not run them.
- `scan`, `analyze`, `reports`, `report`, `log`, `tasks` and `task test` change nothing, as long as
  the tasks do what they say: they run each task's `meta` and `scan`, which are bash with the user's
  rights. `task test <file>` runs that file's code: read it before you test it. A dry run
  (`clean --select … --dry-run`) deletes nothing; it writes a report and a plan.

## Workflow

1. **Scan.** `tmpura scan --json` (seconds to 2 minutes; progress on stderr). Add
   `tmpura analyze --json` when the user asks why the disk is full or what else takes space; it is
   the slow one (often over a minute).
2. **Interpret.** Read the tasks and items (see "Reading a scan"). Sum up per task, biggest first.
3. **Propose.** Show the scan as in "Showing results": the recommended items and the items to
   consider (rules in "What to recommend"), what each frees and what is lost. If the scan has an
   item in task `tm_snapshots`, Time Machine local snapshots keep a copy of what is deleted: say the
   space comes free only as macOS removes them (usually within a day), unless the user also selects
   that item (it runs last; they lose the local hourly versions). Then offer the choices:
   - **Dry run the recommended items** (first, the one you recommend).
   - **Dry run the recommended items + the items to consider you name** (e.g. "+ thin Time Machine
     snapshots"), when there are any.
   - **Clean the recommended items now**: a real run without reviewing a plan. Make the dry run of
     exactly the items shown (step 4), then run its plan at once (step 6) and report (step 7).
4. **Dry run.** Put the items the user agreed to in a selection, a JSON array of `{"task", "id"}`
   taken from the scan's `tasks[].id` and `tasks[].items[].id`, and make a plan:

   ```sh
   echo '[{"task": "package_managers", "id": "@@npm"}, {"task": "package_managers", "id": "@@uv"}]' \
     | tmpura clean --select - --dry-run --json
   ```

   The dry run scans the selected tasks again and prints its report: `plan.created.id` is the plan
   id (the report has the same id), `items[]` what would be cleaned (`status: "ok"`) or is skipped
   (`skipped`, with `reason`: in use, not found), `summary.cleaned` the items and expected kB. When
   every item is skipped there is no plan: `plan.created` is `null`. A selection that is not valid
   JSON, or names a task that does not exist, exits with `2` and prints nothing on stdout.
5. **Approval.** Show the plan to the user, with the sizes from the dry-run report (they can differ
   from the scan): every item with its size and risk, the skipped items with their reason, the
   total, and the plan id. Offer the choices **Run this plan** (first), **Change the selection**
   and **Stop**. Changing the selection means a new dry run and a new plan. When the dry run made no
   plan (nothing to clean), tell the user why the items were skipped.
6. **Run the plan.** `tmpura clean --plan <id> --json`. It scans the plan's tasks again and cleans
   only the plan's items. An item that is gone, was replaced by another file or folder, or is in use
   now is skipped with the reason. A plan is valid for 24 hours; exit code `3` means it was refused
   (unknown, invalid, expired, or tmpura or one of its tasks changed since the dry run, e.g. after
   `task write`): make a new dry run and show it to the user again.
7. **Read the report.** The run prints its JSON report; later, read it with
   `tmpura report <id> --json` (not `--last`: another run, e.g. a cron job, may have come after).
   Tell the user what was cleaned and freed, what failed or was skipped and why, the `sudo`
   commands, and `lowFreed` when less space came free than expected. `summary.free.notFreeKb` is
   the gap, not what any one cause holds: say "not free yet, possibly because …". When `lowFreed`
   names Time Machine snapshots and the run did not include `tm_snapshots`, you may offer **Thin
   Time Machine snapshots** (a new dry run with that item) as one choice, saying it frees space
   only if the snapshots hold the deleted files (items moved to the Trash need the Trash emptied).

Exit codes: `0` ok; `1` a scan or an item failed, or a task of the plan is gone (read the report:
the run itself completed); `2` wrong usage, or a selection that is invalid or names an unknown task; `3` plan refused; `130`
cut short. The text on stderr is progress for humans (an unknown size shows there as `0 kB`); use
the JSON on stdout.

## Showing results

- **Concise.** A table, a line of totals and caveats, the choices. Leave out JSON field names, the
  ids of the selection and what the user did not ask about.
- **Markdown tables** for scans, plans and reports: one row per task (per item when a task has
  several worth telling apart), biggest first, sizes in MB or GB. For a scan:

  | Task | Size | What you lose |
  |---|---|---|
  | npm cache | 1.2 GB | nothing, npm downloads it again |
  | Homebrew: old versions | unknown | old versions of installed formulae |

  Give the items to consider their own table under the recommended ones. A report adds a status
  column (cleaned, skipped or failed, with the reason).
- **Only what frees space.** A row needs a size of at least 1 MB or an unknown size (`kb: null`).
  Tasks that found nothing or less than 1 MB go in one line below the tables ("Nothing to clean:
  pip cache, Go cache, …") and are never offered or selected. `services` items free no space and
  keep their own line (see "What to recommend").
- **Choices as buttons.** At each decision point (steps 3, 5 and 7 of the workflow), end with the
  choices listed there. When your client has a tool that asks the user with options, use it, with
  the recommended choice first; otherwise end with a short numbered list of the same choices.

## Reading a scan

`tmpura scan --json` (full format: JSON.md):

- `freeKb`: free space now. `system`, `host`, `tmpura`: the machine and the version.
- `tasks[]`: one per cleanup task, with `id`, `title`, `section`, `recommended`, `riskNote`,
  `command`, `blockedBy`, `error`, `notes` and `items`. `section` groups them: `caches`, `installs`
  (old versions, stale `node_modules`), `files` (Trash, old Downloads, Time
  Machine local snapshots) and `services`.
- `services` tasks restart a system service (Dock, Finder, menu bar, …). They offer an item
  only when tmpura sees the service misbehave (e.g. the Dock using a lot of CPU); it may be
  recommended then. It fixes a stuck service and frees no space. Audio and Bluetooth need `sudo`: when one is
  stuck, `tmpura analyze` has a finding with the command for the user.
- `recommended` (task and item): harmless to delete, recreated when needed (caches, temp files, old
  versions). `false` means the user decides: documents, downloads, snapshots.
- `riskNote`: what the user loses or notices, for the whole task (it may also describe the task's
  options). Pass on the part that applies to the items you propose. Empty means nothing beyond the
  deleted data, which for a recommended item is recreated when needed.
- `manual` (item): gone for good or slow to get back (AI models, language versions, old Docker images,
  stopped containers). No level selects it. Offer such items only when the user asks for more space or for
  that topic: one by one, by name, each with its `detail`, and select only those the user named. Never
  take "yes, clean up" as a yes for them.
- `items[].detail`: why the item may be safe to clean, what is lost and how to get it back. Always show it for
  a `manual` item; one that starts with `NEEDED` names a project that uses it: advise against it.
- `items[].id`: a path, `@` (the task's `command`), `@@<name>` (one of several commands a task groups,
  e.g. one package manager) or `@<name>` (an **option**, `option: true`: a
  deeper or forced variant, e.g. every old Homebrew version). `items[].label`, when not empty, is the
  text to show instead of the id (options always have one). A command (`@`, `@@<name>`, `@<name>`) acts on what
  exists when it runs, so approving `brew cleanup` approves whatever it cleans then; say so. Where a
  scan finds separate targets, each is its own option (Homebrew: `@uninstall:<formula>`), and a plan
  runs only the ones it names.
- `items[].kb`: size in kB. `null` means unknown (tmpura cannot measure what a command frees): say
  "unknown size", do not guess, and leave it out of totals. `0` is an empty cache folder: nothing to
  gain (see "Showing results").
- `blockedBy`: the app (a `pgrep` pattern) whose open files the task never touches.
  `items[].inUse` names that app when it has the item open now: it will not be cleaned, and the user
  can quit the app and scan again. `inUse: null` means the app does not have that item open (the
  app may still run); tmpura checks again right before cleaning each item.
- `error` on a task: its scan failed or took too long, and its items may be incomplete. Mention it; do not select from
  it.
- `denied`: folders macOS does not let tmpura read, so what they hold is missing. Never report such a task as
  "nothing to clean": say which folders are missing, and that turning on Full Disk Access for the terminal app
  (System Settings → Privacy & Security), then reopening it, lets tmpura see them.
- `notes`: remarks of the scan worth passing on.
- `refills` (on an item): `true` for a cache that fills up again with use. When you give a total, say how much
  of it stays free and how much is free only for a while (`estimate.*.refillsKb`).
- `includes` (on an option): `"@"` when its size contains the size of item `@` of the same task (Homebrew's deep
  cleanup): do not add the two up.
- `estimate.recommended` and `estimate.all`: items and kB at each level; `unknownSize` counts the
  items of unknown size. `recommended` takes the recommended items that are not in use and not
  options, from tasks whose scan did not fail (services included, when they offer an item); `all`
  every item that is not in use and not `manual`.

- `restart`: apps that hold space until they close, outside the estimate. `quit-and-clean`: the user quits
  the app, then you scan and clean again. `restart`: the space comes free when the user restarts it. Show
  `kb` with "~" when `exact` is false. Never quit an app or kill its `pids` yourself: unsaved work can be
  lost.

`tmpura analyze --json` gives `findings[]`:

- `level` (`warn` or `info`), `title`, `text` (a list of paragraphs).
- `command`: a command the user may run; `rows[]`: `label` (what to show), `value` (a path or a
  command), `kind` (`path` or `command`) and `pid` for a process.
- `bars[]`: how the disk or memory is divided (`segments` with `label`, `kb`, `color`).
- "No access to …" and "The analysis is incomplete" come first when something is missing (exit code `1` when
  the analysis broke off): say so before you draw conclusions.
- They cover disk and memory, heavy processes, pending updates, developer leftovers, virtual
  machines and the largest folders: where space goes beyond the tasks. tmpura never acts on them,
  and some commands are destructive (`rm -rf …`, a restart, `kill`): show them with what
  they do, never run them.
- The text was written for the dashboard: ignore remarks about keys ("Enter copies …").

## What to recommend

- **Recommended** (selected by default): recommended items that are not in use and not options, in
  the sections `caches` and `installs`.
- **To consider** (shown in their own table, selected only when the user picks them): items that
  are not recommended (old Downloads, the Trash, Time Machine snapshots, `node_modules` of old
  projects) and options, each with what is lost for good. Name the one or two worth it most in the
  second choice of step 3, e.g. Time Machine snapshots when a cleanup would otherwise not free its
  space at once.
- **Only when the user asks for it:** the level `all`. `services` items: mention one when the scan
  offers it, and say it only restarts the service.
- **Explaining:** say what comes back by itself and what is gone for good. Mention items of unknown
  size and items in use separately, without adding them to the total.

## Reading a report

`tmpura clean … --json` and `tmpura report [<id>|--last] --json` (format: JSON.md; list, newest
first: `tmpura reports --json`):

- `id` (the same as its plan's), `started`, `finished`, `startedBy` (`via`: `dashboard`,
  `headless`, `cli`), `dryRun`, `scanOnly` (a headless run that cleaned nothing: no `--run`, or nothing selected).
- `plan.executed`: the plan this run ran; `plan.created`: `{id, file}` of the plan a dry run wrote.
- `summary`: `items` (a number), `expectedKb`, `cleaned` and `recommended` (each `{items,
  expectedKb}`; in a dry run `cleaned` means "would be cleaned"; `cleaned.refillsKb`: the part of it in caches that fill up
  again with use, so tell the user that this space is free only for a while), `failed`, `skipped`, `interrupted`
  (numbers), `stoppedByUser`, and `free` (`beforeKb`, `afterKb`, `freedKb`: the measured change of
  free space, `0` in a dry run; `notFreeKb`: cleaned but not seen in the free space when much
  less came free than cleaned, `null` otherwise; the cause is not measured). Report what was cleaned and the change of free space
  as two numbers; never call the cleaned size "freed".
- `items[]`: `task`, `taskTitle`, `id`, `name` (the text to show: the command or the path),
  `recommended`, `refills` (a cache that fills up again with use), `riskNote`, `status` (`ok`: cleaned, or would be in a dry run; `failed`, `skipped`,
  `interrupted`), `reason`, `expectedKb` and `freedKb` (`null` when it did not run, as in a dry
  run; noisy, do not report it per item). `interrupted` means the item may be partly cleaned;
  running it again is safe.
- `sudo[]`: `command` and `warning` for the user to run themselves.
- `lowFreed[]`: possible causes when less space came free than the items' size: Time Machine local
  snapshots taken before the run (they can keep deleted files until macOS removes them, usually
  within a day), measured swap growth or a drop in free space, and always the Trash, other apps'
  writes and shared copies. Pass them on in plain words, as possible causes.
- `scanErrors[]`: tasks whose scan failed or whose meta is invalid (an own task: `tmpura task test <file>` shows the same message). `findings`: the analysis, in a scan-only report.
- `denied[]`: folders macOS did not let tmpura read, so what they hold is missing from the report: name them, and
  how to allow access (see "Reading a scan").

## Own tasks

When the user wants tmpura to clean something it does not know yet, write a task for them. Follow
"For agents: creating a task for a user" in TASKS.md. In short: `tmpura tasks --json` shows the
existing tasks; write `<what>.sh` into the user's task folder from `tmpura -h`; check it with
`tmpura task test <file> --json` (never calls `run`, but runs `meta` and `scan`: read the file
first); show the user the whole script, because its `scan` runs as bash on every start; never run the
task's `run` yourself.

## Files and formats

- `tmpura -h`: paths (config file, task folder, task base `lib/task.sh`, built-in tasks, logs and
  reports, JSON.md, TASKS.md, this guide) and the settings in effect.
- JSON.md: every JSON document (`scan`, `analysis`, selection, plan, report, `reports`, `log`,
  `tasks`, `task-test`), with `schema` (now `1`) and `kind`.
- Reports and plans: `~/Library/Logs/tmpura/reports/tmpura-<id>.{txt,json,plan.json}`.
