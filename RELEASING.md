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
   - `npm pack --dry-run` lists only `dist`, `lib`, `tasks`, README, TASKS.md, JSON.md, LICENSE and
     `package.json`;
   - `npm run dev -- --headless --dry-run` works.
2. Bump and tag: `npm version patch|minor -m "chore: release %s"`. This creates the version commit
   and the annotated tag `vX.Y.Z`.
3. Push: `git push --follow-tags`.
4. Publish: `npm publish`. It asks for the 2FA code. `prepare` builds `dist/`, and
   `prepublishOnly` runs the typecheck and `npm test`; if either fails, nothing is published.
5. Write the release notes, from the `feat` and `fix` commits since the previous tag:

   ```sh
   git log --format='- %s' vPREV..vX.Y.Z | grep -E '^- (feat|fix)' > /tmp/notes.md   # edit as needed
   gh release create vX.Y.Z --title vX.Y.Z --notes-file /tmp/notes.md
   ```

6. Verify: `npm view tmpura version` shows the new version, and `npx tmpura@latest -h` works.

The first release (0.1.0) already has its version in `package.json`, so it skips step 2: tag it
with `git tag -a v0.1.0 -m 0.1.0`.

## Changelog

There is no `CHANGELOG.md`. The GitHub release notes are the changelog, written from the
conventional commit messages. Add a file only if users ask for one outside GitHub.
