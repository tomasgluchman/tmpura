# AGENTS.md

For agents that develop tmpura. Agents that use tmpura for a user read [AGENT_GUIDE.md](AGENT_GUIDE.md)
(shipped in the package, path in `tmpura -h`); keep it in step when you change the subcommands, the
JSON formats or the safety rules, and run `npm run skill`: `skills/tmpura/SKILL.md` is the guide with
frontmatter, and a test fails when they differ.

- **Creating a cleanup task** for a user's machine, or adding a built-in one to `tasks/`: follow
  [TASKS.md](TASKS.md). Built-in tasks must work on any Mac: no user-specific paths or tools
  assumed installed (`command -v` first).
- **Running tmpura** to check a change: use `--dry-run`, which deletes nothing. A real run deletes
  files on this machine, so it is the user's call.
- **Tests**: `npm test` passes (macOS) after every change to `src/` or `lib/`. A change in behaviour
  (a fix, a feature, a new safeguard) comes with tests in `test/` that fail without it; a refactor
  keeps the existing tests passing. Cases and fixture tasks: `test/support/case.mjs`. A change that
  tests cannot reach (Ink rendering, a built-in task on a live machine) names its manual check instead.
- The task protocol, variables and helpers are documented in `lib/task.sh`; keep that header in
  step when you change them.
