// The suite's own safety: tmpura children only see the case folder, fixture tasks and the fixture analyzer.

import assert from 'node:assert/strict';
import {mkdirSync, readdirSync, symlinkSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {makeCase, tempDir} from './support/case.mjs';

test('a child scans only the staged fixture tasks and the user tasks of its case', async t => {
	const c = makeCase(t);
	c.task('staged');
	c.task('mine', {user: true});
	const r = await c.tmpura(['scan', '--json']);
	assert.equal(r.code, 0, r.stderr);
	const tasks = JSON.parse(r.stdout).tasks.map(x => [x.id, x.source, x.file]);
	assert.deepEqual(tasks.sort(), [
		['mine', 'user', join(c.home, '.config/tmpura/tasks/mine.sh')],
		['staged', 'built-in', join(c.pkg, 'tasks/staged.sh')],
	]);
});

test('the guard stops a child whose HOME is outside the case folder', async t => {
	const c = makeCase(t);
	c.task('staged');
	c.env.HOME = c.env.XDG_CONFIG_HOME = '/nonexistent-tmpura-test-home';
	const r = await c.tmpura(['scan', '--json']);
	assert.equal(r.code, 99);
	assert.match(r.stderr, /test guard: homedir\(\) leads outside the case folder/);
	assert.deepEqual(c.modes('staged'), [], 'no task script ran');
});

test('the guard stops a child when the staged package holds a script that is not a fixture', async t => {
	const c = makeCase(t);
	c.task('staged');
	writeFileSync(join(c.pkg, 'tasks/real.sh'), 'TITLE=real\nsource "$TMPURA_LIB/task.sh"\n');
	const r = await c.tmpura(['scan', '--json']);
	assert.equal(r.code, 99);
	assert.match(r.stderr, /not a fixture script: .*real\.sh/);
	assert.deepEqual(c.modes('staged'), []);
});

test('the guard stops a child whose log folder is a symlink leading outside the case folder', async t => {
	const c = makeCase(t);
	c.task('staged');
	const elsewhere = tempDir(t);
	mkdirSync(join(c.home, 'Library'));
	symlinkSync(elsewhere, join(c.home, 'Library/Logs'));
	const r = await c.tmpura(['scan', '--json']);
	assert.equal(r.code, 99);
	assert.match(r.stderr, /test guard: LOG_DIR leads outside the case folder/);
	assert.deepEqual(c.modes('staged'), []);
	assert.deepEqual(readdirSync(elsewhere), []);
});

test('the guard stops a child that would let safe_rm delete in the real macOS temp folder', async t => {
	const c = makeCase(t);
	c.task('staged');
	c.env.PATH = process.env.PATH; // without the case's bin/getconf
	const r = await c.tmpura(['scan', '--json']);
	assert.equal(r.code, 99);
	assert.match(r.stderr, /getconf finds the real macOS temp folder/);
	assert.deepEqual(c.modes('staged'), []);
});
