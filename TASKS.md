# Writing your own tasks

A task is one bash file. tmpura loads every `*.sh` file in your task folder when it starts, next to
the built-in tasks: there is nothing to register. The folder is outside the package, so updates
never touch your tasks. A file named like a built-in task (e.g. `brew_cleanup.sh`) replaces it.

`tmpura -h` prints the paths: your task folder (`~/.config/tmpura/tasks/`, unless `tasksDir` in the
config file `~/.config/tmpura/config.json` names another one; see the README), the shared base
`lib/task.sh` (the reference for every variable, helper and the protocol), and the built-in tasks,
which are good examples.

## Examples

Files or folders, offered one by one with their size:

```sh
#!/bin/bash
TITLE="Screenshots older than 60 days (~/Desktop)"
SECTION=files; OS=darwin
RISK_NOTE="deleted for good, not moved to the Trash"
scan() { find "$HOME/Desktop" -maxdepth 1 -name 'Screenshot *' -mtime +60 -print0 2>/dev/null | sized; }
. "$TMPURA_LIB/task.sh"
```

A command, with the size of what it frees (`item_cmd` without a size shows `?`):

```sh
#!/bin/bash
TITLE="Yarn cache"
RECOMMENDED=yes
COMMAND="yarn cache clean"
scan() { command -v yarn >/dev/null || return 0; item_cmd "$(dir_kb "$(yarn cache dir)")"; }
run_cmd() { yarn cache clean; }
. "$TMPURA_LIB/task.sh"
```

An app's cache, skipping files the app has open while it runs:

```sh
#!/bin/bash
TITLE="Slack cache"
OS=darwin; RECOMMENDED=yes
BLOCKED_BY="Slack.app"; BLOCKED_NAME=Slack
scan() { children "$HOME/Library/Application Support/Slack/Cache" | sized; }
. "$TMPURA_LIB/task.sh"
```

Several related things in one task: each is an item with a name, a mark and a reason, listed with `Enter`:

```sh
#!/bin/bash
TITLE="Yarn and Cypress"
RECOMMENDED=yes
CYPRESS="$HOME/Library/Caches/Cypress/9.7.0"
scan() {
  member_cmd yarn "Yarn cache" "$(dir_kb "$HOME/Library/Caches/Yarn")" yes
  member_path "$CYPRESS" "Cypress 9.7.0" manual "no project uses it; back with: npx cypress install"
}
run_cmd() { case "$1" in yarn) yarn cache clean ;; esac; }
. "$TMPURA_LIB/task.sh"
```

A command with an option, a deeper clean shown as `└ [ ] also …` and run only when selected:

```sh
#!/bin/bash
TITLE="Docker: dangling images"
COMMAND="docker image prune -f"
scan() {
  docker info >/dev/null 2>&1 || return 0
  item_cmd
  option_cmd all "also every unused image (docker image prune -af)"
}
run_cmd() { if [ "${1:-}" = all ]; then docker image prune -af; else docker image prune -f; fi; }
. "$TMPURA_LIB/task.sh"
```

## Rules

- **Deleting**: items that are paths are deleted with `safe_rm`, which accepts only paths at least
  two levels below `$HOME`. To clean elsewhere, use a command item (`item_cmd` and `run_cmd`).
- **RECOMMENDED=yes** marks things that are harmless to delete: caches, temp files and old
  versions that apps download or build again. Documents, downloads, projects and settings stay
  `no`, so the user reviews them.
- **One row per topic.** Put related things into one task with `member_cmd <name> <label> <kB|-> <mark>
  [detail] [in use by]` (runs `run_cmd <name>`) and `member_path <path> <label> <mark> [detail] [in use by]`,
  instead of adding a task for each tool.
- **Marks of a member:** `yes` = recommended, `no` = review first, `manual` = gone for good or slow to get
  back. No level selects a `manual` item, not even `all`. Its detail must say why it may be safe to clean, what
  is lost and how to get it back. Check in the run again what the scan relied on (`skip_item`).
- **REFILLS** says whether the space stays free: `yes` = a cache that fills up again with use (the default in the
  section `caches`), `no` = it stays free (the default elsewhere). For one member of a task:
  `REFILLS=yes member_cmd …`.
- **Folders macOS may block** (Downloads, Desktop, Documents, the Trash, other apps' data) look empty to `find`:
  start with `readable "$HOME/Downloads" || return 0`, on its own and not in a pipe. The task then shows *no access*.
- **Tools Apple ships as a stub** (`pip3`, `python3`): use `has pip3 || return 0`, not `command -v`. Running the stub
  opens an install window.
- **scan reads only.** It runs on every start, also in a dry run, and should finish within a minute.
- **scan ends with exit code 0**, also when there is nothing to offer: a tool that is not installed is
  `command -v x >/dev/null || return 0`, not `command -v x && …` (that ends with 1). Any other exit
  code is a scan error, shown to the user and in the report, and its items are never selected by a
  level. `tmpura task test` checks it.
- **Paths go NUL-separated** into `sized` (`find … -print0`, `children`), so any file name works.
- **BLOCKED_BY** names the app that uses the files; its open files are then never touched. An app
  that loads files only when it needs them keeps none open: add `BLOCKED_ALL=yes`, and while it runs
  every item counts as in use (the pattern must not match your task file's own name).
- **on_restart "<what goes away>"** is for files the BLOCKED_BY app deletes itself when it starts: pipe their
  paths (NUL-separated) into it in `scan`. While the app runs, tmpura then advises to restart it, with
  the size (from 200 MB per app); it never deletes these files. Add `rough` as the second argument when
  the app may delete only some of them: the size is shown with `~`. Use it only for behaviour you have
  checked: list the files, restart the app, and see which are gone. A marker the app keeps itself (such as VS
  Code's `.obsolete`) is better than a guess by name or age. Example: `tasks/cache_vscode.sh`.
- **RISK_NOTE** says what the user loses or notices afterwards (a re-download, a slower first start,
  signing in again, lost history), in a few words. Required for built-in tasks (a test checks it).
- **A command acts on what exists when it runs**, not on what the scan saw: approving `brew cleanup`
  approves whatever it cleans then. A plan checks an item's id (and a path's inode), so when the scan
  finds separate targets (packages, versions), offer one item or option per target and have `run_cmd`
  act on that target only; `tasks/brew_cleanup.sh` does it for unneeded dependencies.
- **$RUN_STATE** is a file in which `run_item` can keep something for the next items of the same run; its variables
  are lost after each item. Example: `tasks/stale_node_modules.sh`.
- **skip_item "<reason>"** in `run_cmd` or `run_item` ends the item as skipped instead of failed,
  e.g. when its target changed since the scan.

- **dir_kb "<path>"…** measures a folder for a command item. When part of it cannot be read, the next `item_cmd`,
  `member_cmd` or `option_cmd` says so and is not recommended, so call it right before that item.
- **An option that does the task's own command too** (a deeper clean): give its whole size and `yes` as the last
  argument, `option_cmd all "also …" "$kb" yes`. A total with both selected then counts the shared part once.

## Test

```sh
tmpura task test <your task file>   # syntax (bash -n), meta and scan; never run
tmpura --dry-run                    # the task in its section; running it deletes nothing
```

`task test` prints the meta and the items the scan found, and names every problem: a syntax error, a
failing scan (with its error output), an invalid meta value and every scan line that breaks the
protocol (with its line number). Exit code `0` when there is none, `1` otherwise. It also says when
the file replaces a built-in task. `tmpura tasks` lists the built-in and your own tasks, and which own
task replaces a built-in one.

## For agents: creating a task for a user

1. Find out what to clean: the folder or command, what recreates it, and which app uses it. Done
   when you can tell the user what is lost when it is deleted.
2. Run `tmpura -h` for the paths and `tmpura tasks --json` for the tasks that exist: a task for the
   job may already be there. Read `lib/task.sh` and the built-in task closest to the job.
3. Write the task into the user's task folder from `tmpura -h`, named `<what>.sh`: a plain file name,
   nothing outside that folder. The package's own `tasks/` folder is replaced on every update. A name
   that `tmpura tasks` lists as built-in replaces that task: do that only when the user asks for it,
   and say so. Before you change an existing task, copy it, so the user can go back.
4. Test with `tmpura task test <file> --json` (format in JSON.md). Done when `ok` is true and the
   items are the ones you expect, with their sizes. It never calls `run`; leave `run` to the user: it
   deletes for real.
5. Show the user the whole script, or the change to an existing one: its `scan` runs as bash on every
   start of tmpura, also in a dry run. Then tell them the file path, what the task offers, whether it
   is recommended, and to try it with `tmpura --dry-run`.

Without a shell (the planned MCP server), the same steps use the tools `list_tasks`, `read_task`,
`test_task`, `write_task` and `delete_task`. `write_task` tests the task in a temporary folder first
and puts it into the task folder (only there) only when the test passes, keeping the previous
version in `task-backups/` in the config folder; a task that fails is not activated. It returns the
script, the diff against the active version, the test result and `activated`; `delete_task` removes only own tasks, into the same backups.
