# Releasing

Maintainer notes, not shipped in the npm package.

## Versions

tmpura is in `0.x`: the CLI, and later the JSON output and the MCP tools, can still change.

- `patch` (0.1.0 → 0.1.1): fixes and new tasks.
- `minor` (0.1.x → 0.2.0): new features, or a change to how something already works (flags,
  output, the task protocol).
- `1.0.0`: once the interfaces agents rely on are stable.

## Steps

1. Check:
   - `main` is clean and pushed;
   - `npm run typecheck` passes;
   - `npm test` passes (macOS only: the tests use `lsof`, `pgrep` and the macOS log folder);
   - `CHANGELOG.md` has a section for the new version (see Changelog below), with "Breaking" when
     users must change something;
   - `npm pack --dry-run` lists only `dist`, `lib`, `tasks`, `skills`, README, CHANGELOG.md,
     TASKS.md, JSON.md, AGENT_GUIDE.md, LICENSE and `package.json`;
   - `npm run skill` changes nothing (the skill matches AGENT_GUIDE.md; the tests check it too);
   - `npm run dev -- --headless --dry-run` works.
2. Bump and tag: `npm version patch|minor -m "chore: release %s"`. This creates the version commit
   and the annotated tag `vX.Y.Z`; its `version` script gives `.claude-plugin/plugin.json` the same
   version, so Claude Code plugin users get the agent guide at releases, not at every commit.
3. Push: `git push --follow-tags`.
4. Publish: `npm publish`. It asks for the 2FA code. `prepare` builds `dist/`, and
   `prepublishOnly` runs the typecheck and `npm test`; if either fails, nothing is published.
5. Publish the release notes: the version's section of `CHANGELOG.md`, without its heading:

   ```sh
   awk '/^## X\.Y\.Z/{f=1; next} /^## /{f=0} f' CHANGELOG.md > /tmp/notes.md
   gh release create vX.Y.Z --title vX.Y.Z --notes-file /tmp/notes.md
   ```

6. Verify: `npm view tmpura version` shows the new version, and `npx tmpura@latest -h` works.

The first release (0.1.0) already has its version in `package.json`, so it skips step 2: tag it
with `git tag -a v0.1.0 -m 0.1.0`.

## Changelog

`CHANGELOG.md` ships in the package and is the source of the GitHub release notes. Before the version
bump, turn its `X.Y.Z (unreleased)` heading into `X.Y.Z` and check it against the `feat`, `fix` and
`perf` commits since the previous tag (`git log --format='- %s' vPREV..HEAD`). Write it for users:
what changed for them, and under "Breaking" what they must change.
