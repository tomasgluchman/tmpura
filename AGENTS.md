# AGENTS.md

- **Creating a cleanup task** for a user's machine, or adding a built-in one to `tasks/`: follow
  [TASKS.md](TASKS.md). Built-in tasks must work on any Mac: no user-specific paths or tools
  assumed installed (`command -v` first).
- **Running tmpura** to check a change: use `--dry-run`, which deletes nothing. A real run deletes
  files on this machine, so it is the user's call.
- The task protocol, variables and helpers are documented in `lib/task.sh`; keep that header in
  step when you change them.
