// lib/task.sh: safe_rm (the only way built-in tasks delete), sized() and the in-use check, through the
// task protocol (bash <task> run|scan) with fixture tasks.

import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {makeCase} from './support/case.mjs';

const results = lines => Object.fromEntries(lines.filter(([k]) => k === 'ok' || k === 'err').map(([k, id, text]) => [id, k === 'ok' ? 'ok' : text]));

test('safe_rm removes a nested target and refuses everything else', async t => {
	const c = makeCase(t);
	c.task('rm', {runItem: false}); // task.sh's default run_item: safe_rm
	const h = c.home;
	const file = (path, text = 'keep') => (mkdirSync(join(path, '..'), {recursive: true}), writeFileSync(path, text), path);
	const nested = join(h, 'a/b/target');
	file(join(nested, 'inner'));
	const direct = file(join(h, 'direct'));
	const outside = file(join(c.outside, 'x/victim'));
	const keep = file(join(h, 'a/b/keep'));
	const dotdot = `${h}/a/b/../b/keep`; // not join(): it would resolve the ..
	const real = file(join(h, 'a/real/inner'));
	const link = join(h, 'a/link');
	symlinkSync(join(h, 'a/real'), link);
	const away = file(join(c.outside, 'd/victim'));
	symlinkSync(join(c.outside, 'd'), join(h, 'a/out'));
	const throughLink = join(h, 'a/out/victim');

	const r = await c.bash('rm', 'run', {ids: [nested, direct, outside, dotdot, link, throughLink]});
	const res = results(r.lines);
	assert.equal(res[nested], 'ok');
	assert.equal(existsSync(nested), false);
	assert.match(res[direct], /^refused \(outside \$HOME\)/);
	assert.match(res[outside], /^refused \(outside \$HOME\)/);
	assert.match(res[dotdot], /^refused: /);
	assert.match(res[link], /^refused \(symlink\)/);
	assert.match(res[throughLink], /^refused \(a symlinked folder leads outside \$HOME/);
	for (const f of [direct, outside, keep, real, away]) assert.equal(readFileSync(f, 'utf8'), 'keep', f);
	assert.ok(lstatSync(link).isSymbolicLink());
	assert.ok(lstatSync(join(h, 'a/out')).isSymbolicLink());
});

test('sized() skips names with a tab or newline and leaves their valid prefix alone', async t => {
	const c = makeCase(t);
	c.task('names');
	const pre = c.input('names', 'pre', 4);
	const tab = c.input('names', 'pre\tsuffix', 16);
	const newline = c.input('names', 'pre\nnext', 16);
	const other = c.input('names', 'other', 8);
	const before = c.snapshot([pre, tab, newline, other]);
	const r = await c.bash('names', 'scan');
	assert.equal(r.code, 0);
	const items = r.lines.filter(([k]) => k === 'item').map(([, kb, , id]) => [id, Number(kb)]);
	assert.deepEqual(items.sort(), [[other, 8], [pre, 4]]);
	assert.deepEqual(c.contents([pre, tab, newline, other]), before);
});

test('in use: lsof output decides, and everything is in use when lsof lists nothing', async t => {
	const c = makeCase(t);
	c.task('busy', {blockedBy: 'some-app', blockedName: 'Some App'});
	const open = c.input('busy', 'open');
	const free = c.input('busy', 'free');
	// Stub pgrep and lsof (bin/ is first on PATH); OPEN_PATH is the file the stub lsof lists.
	const inUse = async () => Object.fromEntries((await c.bash('busy', 'scan', {env: {OPEN_PATH: open}})).lines.filter(([k]) => k === 'item').map(([, , , id, use]) => [id, use]));

	c.stub('pgrep', 'echo 4242');
	c.stub('lsof', `printf 'p4242\\nn%s\\n' "$OPEN_PATH"`);
	assert.deepEqual(await inUse(), {[open]: 'Some App', [free]: ''});

	c.stub('lsof', 'exit 0'); // the app runs, but its files cannot be listed
	assert.deepEqual(await inUse(), {[open]: 'Some App', [free]: 'Some App'});

	c.stub('pgrep', 'exit 1'); // the app is not running
	assert.deepEqual(await inUse(), {[open]: '', [free]: ''});
});

test('BLOCKED_ALL: while the app runs every item is in use, also in the run; otherwise none', async t => {
	const c = makeCase(t);
	c.task('all', {blockedBy: 'some-app', blockedName: 'Some App', blockedAll: true});
	const a = c.input('all', 'a');
	const b = c.input('all', 'b');
	const inUse = async () => Object.fromEntries((await c.bash('all', 'scan')).lines.filter(([k]) => k === 'item').map(([, , , id, use]) => [id, use]));

	c.stub('pgrep', 'echo 4242');
	c.stub('lsof', `printf 'p4242\\nn/elsewhere\\n'`); // it has no item open
	assert.deepEqual(await inUse(), {[a]: 'Some App', [b]: 'Some App'});
	const run = await c.bash('all', 'run', {ids: [a]});
	assert.deepEqual(run.lines, [['skip', a, 'in use by Some App']]);
	assert.deepEqual(c.calls('all'), []);

	c.stub('pgrep', 'exit 1');
	assert.deepEqual(await inUse(), {[a]: '', [b]: ''});
});

test('codex_runtimes: its process pattern matches Codex, not the task script itself', () => {
	const pattern = /^BLOCKED_BY="([^"]+)"/m.exec(readFileSync(join(import.meta.dirname, '../tasks/codex_runtimes.sh'), 'utf8'))[1];
	const matches = command => spawnSync('grep', ['-qE', pattern], {input: command}).status === 0;
	for (const command of [
		'codex',
		'/Users/me/.codex/packages/app-server-daemon/releases/0.177.1-aarch64-apple-darwin/bin/codex app-server --listen unix://',
		'/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex -c x=1 app-server',
		'/Applications/ChatGPT.app/Contents/Frameworks/Codex Framework.framework/Versions/1/Helpers/Codex (Aperitif).app/Contents/MacOS/Codex (Aperitif)',
	]) assert.ok(matches(command), command);
	assert.equal(matches('bash /usr/local/lib/node_modules/tmpura/tasks/codex_runtimes.sh scan'), false);
});
