# JSON formats

For scripts and agents. Every command below prints one JSON document on stdout with `--json`;
progress and errors go to stderr. Every document has `schema` (the format version, now `1`) and
`kind`. A field may be added in the same schema version; a change that breaks readers raises it.

Exit codes: `0` ok, `1` a scan or an item failed (or the report or log asked for is missing, or
`task test` found problems),
`2` wrong usage, `3` the plan is refused (unknown, invalid, expired or its tasks changed), `130` the run was cut short
by a second Ctrl+C or SIGTERM (the report is still written).

Sizes are in kB (`kb`, `…Kb`); `null` means unknown. Times are ISO 8601 in UTC.

## `tmpura scan --json`

Scans every task; deletes nothing.

```jsonc
{
  "schema": 1, "kind": "scan", "tmpura": "0.3.0", "host": "mac.local",
  "system": {"os": "macOS 15.1 (Darwin 24.1.0)", "platform": "darwin", "arch": "arm64", "cpu": "Apple M3 Pro", "ramGb": 36},
  "freeKb": 16937276,
  "tasks": [{
    "id": "brew_cleanup",                  // file name without .sh; use it in selections
    "file": "/…/tasks/brew_cleanup.sh",
    "source": "built-in",               // or "user" (your task folder, tmpura -h)
    "title": "Homebrew: old versions and downloads",
    "section": "installs",              // caches | installs | files | services
    "recommended": true,                // the task is harmless to run (caches, temp files, old versions)
    "riskNote": "…",                    // what can go wrong; tell the user
    "command": "brew cleanup --prune=30",
    "blockedBy": "",                    // pgrep pattern of an app whose open files are never touched
    "error": null,                      // why the scan failed (non-zero exit, timeout, a line that breaks
                                        // the protocol, as `task test` words it) or the task's meta is
                                        // invalid (then it is not scanned); its items may be incomplete
    "notes": [],                        // remarks of the scan
    "denied": [],                       // folders macOS does not let the scan read: what they hold is missing
    "items": [{
      "id": "@",                        // a path, "@" (the task's command), "@@<name>" (one
                                        // of several commands in the task) or "@<name>" (an option)
      "label": "",                      // shown instead of the id, if set
      "kb": 1048576,
      "recommended": true,
      "manual": false,                  // gone for good or slow to get back: no level selects it, only
                                        // the user, by name
      "refills": false,                 // a cache that fills up again with use: free only for a while
      "includes": null,                 // "@": the size of this option contains that of item "@"; when both
                                        // are selected, count "@" once (estimate and reports do)
      "detail": "",                     // why it may be safe to clean and what is lost, if the task says
      "inUse": null,                    // name of the app that has it open: it will not be cleaned
      "option": false                   // an optional extra command, never selected with its task
    }]
  }],
  "estimate": {                         // the same selection as Ctrl+R and Ctrl+A in the dashboard
    "recommended": {"items": 8, "kb": 1354036, "refillsKb": 1048576, "unknownSize": 2},
    "all": {"items": 326, "kb": 11362120, "refillsKb": 2097152, "unknownSize": 5}
  },
  "restart": [{                         // apps to quit or restart to free space, from 200 MB, largest first;
                                        // not part of the estimate
    "app": "Chrome",
    "action": "quit-and-clean",         // its files can be cleaned once it is closed; or "restart": the
                                        // space comes free by itself when the app restarts
    "kb": 1197968,
    "exact": false,                     // false: a rough size, show it with "~"
    "detail": "Google apps cache (~/Library/Caches/Google)",
    "pids": [635, 1372],
    "runningSec": 2687210               // of its oldest process; null if unknown
  }]
}
```

The level `recommended` takes the recommended items that are not in use and not options, from
tasks whose scan did not fail; `all` takes every item that is not in use and not `manual`.

## `tmpura analyze --json`

Findings tmpura does not act on: disk, memory, processes, large folders, VMs. Read-only. The restart
advice needs a scan: it is in `scan --json`, and among the findings of a scan-only report,
after "No access to …" and "The analysis is incomplete" when there are any.

```jsonc
{
  "schema": 1, "kind": "analysis", "tmpura": "0.3.0", "host": "mac.local",
  "findings": [{
    "level": "warn",                    // or "info"
    "title": "Disk: 16.1 GB free of 460.4 GB",
    "text": ["…"],                      // explanation, one paragraph per entry
    "command": null,                    // a command the user may run (never run it without asking)
    "bars": [{"caption": "of 460 GB", "segments": [{"label": "free", "kb": 16937276, "color": "green"}]}],
    "rows": [{
      "label": "43.0 %  WindowServer (pid 373)",
      "value": "kill 373",              // what the dashboard copies
      "kind": "command",                // "path" or "command"
      "pid": 373                        // only for "kill <pid>" rows
    }]
  }]
}
```

A finding titled "The analysis is incomplete" means the analysis failed or took too long; the exit code is
then `1`. "No access to …" lists the folders macOS blocks.

## Selection: `tmpura clean --select <file|-> --dry-run`

A JSON array of items from the scan, read from a file or stdin (`-`):

```json
[{"task": "brew_cleanup", "id": "@"}, {"task": "downloads_old", "id": "/Users/me/Downloads/old.dmg"}]
```

The dry run deletes nothing and writes a report and a plan. An item the scan does not find or that
is in use is skipped, with the reason; when every item is skipped, there is no plan
(`plan.created` is `null`). A selection naming a task that does not exist is refused (exit `2`):
no report, no plan. A real run needs a plan.

## Plan: `tmpura-<id>.plan.json`

Written by every dry run (dashboard, headless, `clean --select … --dry-run`) next to its reports,
with the same id. It holds the items the dry run would clean.

```jsonc
{
  "schema": 1, "kind": "plan", "id": "20261209-151101",
  "created": "2026-12-09T14:11:01.000Z", "expires": "2026-12-10T14:11:01.000Z",
  "user": "me", "host": "mac.local", "tmpura": "0.3.0",
  "report": "/…/reports/tmpura-20261209-151101.txt",
  "tasks": {"downloads_old": {"file": "/…/tasks/downloads_old.sh", "sha256": "…"}},
                                        // the code of each task in the plan (since 0.5.0)
  "items": [{
    "task": "downloads_old", "id": "/Users/me/Downloads/old.dmg", "name": "/Users/me/Downloads/old.dmg",
    "expectedKb": 812000, "includes": null, "recommended": false, "riskNote": "…",
    "inode": "16777231:4211802",        // device:inode of a path when planned; null for commands
    "mtime": "2026-10-01T08:00:00.000Z" // recorded only, not compared
  }]
}
```

`tmpura clean --plan <id>` scans the plan's tasks again and cleans only the plan's items. It skips
an item that is no longer found, has another inode (replaced) or is in use, with the reason in the
report. A cache that grew is the same item. A plan older than 24 hours is refused (exit `3`), and so
is a plan made by another tmpura version, or one whose task file is now another file or has other
content (an edited task, or an own task that replaces a built-in one): the same id could now run
other code.

## Report: `tmpura-<id>.json`

Every run (real and dry) writes `tmpura-<id>.txt` and `tmpura-<id>.json` with the same data. The
id is the start time; runs started in the same second get `-2`, `-3`, … When a headless run cleans
nothing (no `--run`, `--level none`, or nothing to clean), it writes a scan-only report instead: `scanOnly` is
true, `items` are what the scan found (status `found`), `findings` holds the analysis, and there is
no plan and no log.

```jsonc
{
  "schema": 1, "kind": "report", "id": "20261209-151101", "tmpura": "0.3.0",
  "started": "…", "finished": "…",
  "user": {"name": "me", "uid": 501}, "host": "mac.local", "system": {…},   // as in scan
  "startedBy": {"via": "headless", "terminal": false, "level": "recommended"},
                                        // via: dashboard | headless | cli | mcp (with "client")
  "command": ["/…/tmpura", "--headless"],
  "dryRun": false,
  "scanOnly": false,
  "plan": {"executed": null,            // id of the plan this run executed
           "created": null},            // dry run: {"id", "file"} of the plan it wrote; null when no
                                        // item can be cleaned (all skipped): no plan is written
  "update": null,                       // a newer tmpura version, if known
  "summary": {
    "items": 12, "expectedKb": 2400000,
    "cleaned": {"items": 10, "expectedKb": 2300000, "refillsKb": 1048576},   // dry run: would be cleaned
    "recommended": {"items": 11, "expectedKb": 2350000},
    "failed": 1, "skipped": 1, "interrupted": 0, "stoppedByUser": false,
    "free": {"beforeKb": 16000000, "afterKb": 18100000, "freedKb": 2100000,
             "notFreeKb": null}         // cleaned but not seen in the free space when much less came
                                        // free than cleaned; the cause is not measured (see lowFreed)
  },
  "lowFreed": [],                       // possible causes when notFreeKb is set
  "sudo": [{"task": "…", "command": "sudo …", "warning": "…"}],   // for the user to run; never run them
  "scanErrors": [{"task": "…", "title": "…", "error": "…"}],
  "denied": [],                         // folders tmpura may not read
  "findings": null,                     // scan-only: the analysis findings, as in analyze
  "items": [{
    "task": "brew_cleanup", "taskTitle": "Homebrew: old versions and downloads", "id": "@", "name": "brew cleanup --prune=30",
    "status": "ok",                     // ok (dry run: would be cleaned) | failed | skipped | interrupted
                                        // (the task ended during the item: it may be partly cleaned,
                                        // running it again is safe) | found (scan-only)
    "reason": null,                     // why it failed or was skipped
    "expectedKb": 1048576,              // size from the scan
    "freedKb": 1040000,                 // change of free space while it ran; null if it did not run.
                                        // Noisy (other writes, snapshots): not what the item freed
    "recommended": true, "manual": false, "refills": false, "includes": null, "detail": "", "riskNote": "…"   // as in scan
  }],
  "log": ["== cleanup ==", "…"]
}
```

## `tmpura reports --json`

```jsonc
{
  "schema": 1, "kind": "reports", "tmpura": "0.3.0", "host": "mac.local", "dir": "/…/reports",
  "reports": [{                         // newest first
    "id": "20261209-151101", "txt": "/…/tmpura-20261209-151101.txt",
    "json": "/…/tmpura-20261209-151101.json",   // null for reports from before 0.3.0
    "plan": null,                       // path of the plan, if the run wrote one
    "started": "…", "startedBy": {…}, "dryRun": true, "scanOnly": false, "summary": {…}
                                        // null without a JSON report
  }]
}
```

`tmpura report [<id>|--last] --json` prints one report as above.

## `tmpura log [--date YYYY-MM-DD] --json`

The daily log (default: today, by UTC date), as lines starting with the local time:

```json
{"schema": 1, "kind": "log", "tmpura": "0.3.0", "host": "mac.local", "date": "2026-12-09", "file": "/…/2026-12-09.log", "lines": ["14:11:01 == scan (free 16.1 GB) =="]}
```

## `tmpura tasks --json`

Every task file, built-in and own. Runs no task code.

```jsonc
{
  "schema": 1, "kind": "tasks", "tmpura": "0.4.0", "host": "mac.local",
  "dirs": {"builtIn": "/…/tasks", "user": "/Users/me/.config/tmpura/tasks"},
  "tasks": [{
    "id": "brew_cleanup", "source": "built-in", "file": "/…/tasks/brew_cleanup.sh",
    "overrides": null,                  // own task: the built-in task it replaces
    "overriddenBy": "/Users/me/.config/tmpura/tasks/brew_cleanup.sh"   // built-in task: the own task that replaces it
  }]
}
```

## `tmpura task test <file> --json`

Checks a task file: `bash -n`, then `meta` and `scan` as tmpura runs them. Never calls `run`. Exit
code `0` when `ok`, `1` when there are problems.

```jsonc
{
  "schema": 1, "kind": "task-test", "tmpura": "0.4.0", "host": "mac.local",
  "file": "/Users/me/.config/tmpura/tasks/yarn_cache.sh", "id": "yarn_cache",
  "ok": false,                          // no problems
  "problems": ["scan line 2: recommended \"maybe\" must be yes or no: \"item\\t12\\tmaybe\\t/Users/me/x\\t\""],
  "warnings": [],                       // e.g. "replaces the built-in task …", or an OS this machine is not
  "overrides": null,                    // the built-in task this file replaces, if it is in your task folder
  "syntax": {"ok": true, "error": null},
  "meta": {"ok": true, "error": null, "values": {"title": "Yarn cache", "section": "caches", "recommended": "yes", "…": "…"}},
                                        // null when the syntax check failed
  "scan": {                             // null when meta failed or the task is for another OS
    "ok": false, "error": null,         // error: the scan's exit code or error output
    "items": [{"id": "@", "label": "", "kb": 1024, "recommended": true, "manual": false, "refills": true, "includes": null, "detail": "", "inUse": null, "option": false}],
    "notes": [],
    "denied": [],                       // folders it may not read
    "restart": [],                      // on_restart lines: {"kb", "exact", "text"}
    "invalidLines": [{"line": 2, "text": "item\t12\tmaybe\t/Users/me/x\t", "problem": "recommended \"maybe\" must be yes or no"}]
  }
}
```
