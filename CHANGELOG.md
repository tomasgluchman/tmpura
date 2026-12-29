# Changelog

What changed for users, newest first. The version policy is in RELEASING.md.

## 0.7.0 (unreleased)

### Breaking

- **Audio and Bluetooth restarts are no longer cleanup tasks** (`svc_audio`, `svc_bluetooth`): they need `sudo`. When
  one of the services is stuck, the analysis gives you the command to run. No built-in task uses `sudo` any more.
- **Old npm logs and npx packages are separate items** instead of the one item `@@npm-old`. Remove that id
  from selections you saved for `clean --select`.
- **Plans made before the upgrade are refused** (exit 3), as after every update. Make a new dry run.
- `tmpura analyze` exits 1 when the analysis fails or takes too long. Before, it exited 0.
- In the dashboard you can select items only once the scan is done.

### Fixes

- **The Chrome task no longer offers Android Studio's folder.** That folder holds Local History, which nothing brings
  back, and it was recommended. Only Chrome's own folders are offered now.
- `node_modules`: a change at any depth, or anywhere in the same repository, now counts as use, and is checked again
  right before deleting. When you clean only some `node_modules` of a repository, the rest is offered again
  after 90 days.
- Downloads: the age counts from when an item arrived, not only from the date it carries. Installers are offered
  after 7 days instead of at once.
- npm: a plan deletes only the old logs and npx packages it lists, and skips a package used since the scan.
- pip: no window asks you to install Apple's developer tools when they are missing.
- The sizes of the npm and bun caches come from the folder the tool really uses.
- Services such as the Dock no longer look stuck on a Mac whose language writes decimals with a comma.

### New

- **What tmpura cannot see, it says.** A folder that macOS blocks shows *no access* instead of looking empty, and
  the analysis opens the Full Disk Access setting for you. An item that can be read only in part is never
  recommended. A scan that takes too long shows *timed out*, and no level selects its items.
- **`↻` marks caches that fill up again with use.** The confirmation and the report say how much of the total they are.
- Homebrew: the cleanup shows the size `brew cleanup --dry-run` reports. With the deep cleanup also selected,
  totals count the shared part once.
- The analysis lists the largest hidden folders (`~/.ollama`, `~/.cache/*`, …) and large files in hidden folders of
  projects. Its restart command lets apps ask you to save first.
- Text output of the analysis includes the explanations, not only the titles.
- For your own tasks (TASKS.md): `REFILLS`, `readable`, `has`, `$RUN_STATE`, and an `option_cmd` whose size includes
  the task's own item. A folder measured with `dir_kb` that can be read only in part is no longer recommended.
- JSON: items have `refills` and `includes`, totals have `refillsKb`, and scans and reports have `denied`.

## 0.6.0

### Breaking

- **Package manager caches are one task, `package_managers`.** It replaces `npm_cache`, `npm_old`,
  `pip_cache`, `uv_cache`, `uv_prune`, `bun_cache` and `go_cache`. The task `ai_models` replaces `chrome_model`.
  Selections saved for `clean --select` must use the new names (`tmpura scan --json` lists them). An own
  task with an old name no longer replaces a built-in one: it runs next to the new task.
- **Plans made before the upgrade are refused** (exit 3), as after every update. Make a new dry run.

### New

- **Developer cleanups**, recommended:
  - Package managers: also pnpm, Yarn, Deno, Cargo, Gradle and CocoaPods. Maven, Go modules and Yarn 2+ are
    offered for review.
  - Docker: untagged images and the build cache, only of a Docker on this Mac.
  - Xcode: build data, old device support files, unavailable simulators. Archives are never offered.
  - Test browsers: old Playwright, Puppeteer and Cypress versions; the newest one and every Playwright browser
    an installed project needs stay.
- **Careful items**, which no level selects, not even `all`: you pick them by hand. Each one says why it
  may be safe to clean, what is lost and how to get it back, and the confirmation names it again.
  - Old Docker images and stopped containers.
  - Old Node (nvm), Python (pyenv) and Rust (rustup) versions, with the project that still asks for one.
  - AI models of Ollama, Hugging Face and LM Studio.
- **Quit or restart apps to free space:** a new first finding in the analysis, and `restart` in
  `scan --json`. It lists apps that hold at least 200 MB: caches in use, and deleted files a running program still
  holds open. `~` marks a rough size. tmpura never quits an app.
- The VS Code task also cleans the downloaded extension packages (`CachedExtensionVSIXs`).
- The analysis lists Docker images in use and volumes; tmpura never deletes them.
- Dashboard: tasks with nothing to clean are hidden (`h` shows them), `n` / `p` jump between sections,
  `←` / `→` between findings, `Home` / `End` work in every list.
- For your own tasks: `member_cmd` and `member_path` put several items into one task, the mark `manual` makes
  an item careful, and `on_restart` advises to restart an app that cleans up when it starts (TASKS.md).
- JSON: items have `manual` and `detail`.

## 0.5.0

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
