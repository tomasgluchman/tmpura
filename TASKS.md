# Writing your own tasks

A task is one bash file. tmpura loads every `*.sh` file in your task folder when it starts, next to
the built-in tasks: there is nothing to register. The folder is outside the package, so updates
never touch your tasks. A file named like a built-in task (e.g. `npm_cache.sh`) replaces it.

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
scan() { command -v yarn >/dev/null && item_cmd "$(dir_kb "$(yarn cache dir)")"; }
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
- **scan reads only.** It runs on every start, also in a dry run, and should finish within a minute.
- **Paths go NUL-separated** into `sized` (`find … -print0`, `children`), so any file name works.
- **BLOCKED_BY** names the app that uses the files; its open files are then never touched.
- **RISK_NOTE** says what the user loses, in a few words.

## Test

```sh
TMPURA_LIB=<lib folder from tmpura -h> bash <your task file> meta   # title, section, …
TMPURA_LIB=<lib folder from tmpura -h> bash <your task file> scan   # item lines: item, kB, recommended, path
tmpura --dry-run                                                       # the task in its section; running it deletes nothing
```

## For agents: creating a task for a user

1. Find out what to clean: the folder or command, what recreates it, and which app uses it. Done
   when you can tell the user what is lost when it is deleted.
2. Run `tmpura -h` for the paths. Read `lib/task.sh` and the built-in task closest to the job.
3. Write the task into the user's task folder from `tmpura -h`, named `<what>.sh`. The package's
   own `tasks/` folder is replaced on every update.
4. Test with `meta` and `scan` (see Test). Done when `scan` prints the expected items with their
   sizes. Leave `run` to the user: it deletes for real.
5. Tell the user the file path, what the task offers, whether it is recommended, and to try it with
   `tmpura --dry-run`.
