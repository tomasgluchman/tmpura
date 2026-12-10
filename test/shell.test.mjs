// lib/task.sh: safe_rm (the only way built-in tasks delete), sized() and the in-use check, through the
// task protocol (bash <task> run|scan) with fixture tasks.

import assert from 'node:assert/strict';
import {chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync, writeFileSync} from 'node:fs';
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
	c.input('names', 'pre\tsuffix', 16);
	c.input('names', 'pre\nnext', 16);
	const other = c.input('names', 'other', 8);
	const r = await c.bash('names', 'scan');
	assert.equal(r.code, 0);
	const items = r.lines.filter(([k]) => k === 'item').map(([, kb, , id]) => [id, Number(kb)]);
	assert.deepEqual(items.sort(), [[other, 8], [pre, 4]]);
});

test('in use: lsof output decides, and everything is in use when lsof lists nothing', async t => {
	const c = makeCase(t);
	c.task('busy', {blockedBy: 'some-app', blockedName: 'Some App'});
	const open = c.input('busy', 'open');
	const free = c.input('busy', 'free');
	const bin = join(c.dir, 'bin');
	mkdirSync(bin);
	const stub = (name, body) => (writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`), chmodSync(join(bin, name), 0o755));
	const inUse = async () => Object.fromEntries((await c.bash('busy', 'scan', {path: `${bin}:${process.env.PATH}`})).lines.filter(([k]) => k === 'item').map(([, , , id, use]) => [id, use]));

	stub('pgrep', 'echo 4242');
	stub('lsof', `printf 'p4242\\nn%s\\n' '${open}'`);
	assert.deepEqual(await inUse(), {[open]: 'Some App', [free]: ''});

	stub('lsof', 'exit 0'); // the app runs, but its files cannot be listed
	assert.deepEqual(await inUse(), {[open]: 'Some App', [free]: 'Some App'});

	stub('pgrep', 'exit 1'); // the app is not running
	assert.deepEqual(await inUse(), {[open]: '', [free]: ''});
});
