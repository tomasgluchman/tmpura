# Releasing

Maintainer notes, not shipped in the npm package.

## Versions

tmpura is in `0.x`: the CLI, and later the JSON output and the MCP tools, can still change.

- `patch` (0.1.0 → 0.1.1): fixes and new tasks.
- `minor` (0.1.x → 0.2.0): new features, or a change to how something already works (flags,
  output, the task protocol).
- `1.0.0`: once the interfaces agents rely on are stable.

## Steps

1. Write the version's section at the top of `CHANGELOG.md` under `## X.Y.Z (unreleased)` (see
   Changelog below) and commit it on `main`.
2. Optional checks the script does not do: `npm pack --dry-run` lists only `dist`, `lib`, `tasks`,
   `skills`, README, CHANGELOG.md, TASKS.md, JSON.md, AGENT_GUIDE.md, LICENSE and `package.json`;
   `npm run dev -- --headless --dry-run` works.
3. `npm run release`. It takes the version from that heading and:
   - prepares: checks that `main` is clean and not behind `origin/main` and that the version is newer
     than `package.json`; runs the typecheck and `npm test` (macOS only); then makes the commit
     `chore: release X.Y.Z` and the tag `vX.Y.Z` (version in `package.json` and
     `.claude-plugin/plugin.json`, heading without "(unreleased)");
   - publishes: `npm publish` (asks for the 2FA code; `prepublishOnly` runs the checks again), pushes
     `main` and the tag, which is also the Claude Code plugin release (users get it because its
     version changed), and creates the GitHub release with the changelog section as notes.

   Steps already done are skipped, so after a failure (a wrong 2FA code, no network) fix the cause and
   run it again. `npm run release -- --prepare` stops before publishing: an agent prepares, you
   publish.
4. Verify: `npx tmpura@latest -h` works.

The official Claude plugin directory, if the plugin is ever listed there, is a separate manual
submission in Anthropic's developer portal.

## Changelog

`CHANGELOG.md` ships in the package and is the source of the GitHub release notes. Check the new
section against the `feat`, `fix` and `perf` commits since the previous tag
(`git log --format='- %s' vPREV..HEAD`). Write it for users:
what changed for them, and under "Breaking" what they must change.
