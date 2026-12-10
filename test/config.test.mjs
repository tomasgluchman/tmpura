// The config file (<XDG_CONFIG_HOME>/tmpura/config.json): defaults without it, tasksDir, updateCheck, and the
// defaults with a message when it is invalid.

import assert from 'node:assert/strict';
import {mkdirSync, renameSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {makeCase} from './support/case.mjs';

const configFile = c => join(c.home, '.config/tmpura/config.json');
const writeConfig = (c, data) => writeFileSync(configFile(c), typeof data === 'string' ? data : JSON.stringify(data));

/** A user task written to a folder other than the default one. */
const taskIn = (c, id, dir) => {
	c.task(id, {user: true});
	mkdirSync(dir, {recursive: true});
	renameSync(join(c.home, '.config/tmpura/tasks', `${id}.sh`), join(dir, `${id}.sh`));
};

const scanned = async c => {
	const r = await c.tmpura(['scan', '--json']);
	assert.equal(r.code, 0, r.stderr);
	return {tasks: JSON.parse(r.stdout).tasks.map(t => [t.id, t.source, t.file]).sort(), stderr: r.stderr};
};

test('without a config file the defaults apply, and -h says so', async t => {
	const c = makeCase(t);
	c.task('mine', {user: true});
	assert.deepEqual((await scanned(c)).tasks, [['mine', 'user', join(c.home, '.config/tmpura/tasks/mine.sh')]]);
	const help = await c.tmpura(['-h']);
	assert.equal(help.code, 0);
	assert.match(help.stdout, new RegExp(`^config file +${configFile(c)} \\(none: the defaults\\)$`, 'm'));
	assert.match(help.stdout, new RegExp(`^ +updateCheck true, tasksDir ${join(c.home, '.config/tmpura/tasks')}$`, 'm'));
	assert.equal(help.stderr, '');
});

test('tasksDir moves the own tasks folder, with ~ expanded, and -h shows it', async t => {
	const c = makeCase(t);
	const dir = join(c.home, 'dotfiles/tmpura-tasks');
	taskIn(c, 'kept', dir);
	c.task('ignored', {user: true}); // in the default folder, which no longer counts
	writeConfig(c, {tasksDir: '~/dotfiles/tmpura-tasks'});
	const {tasks, stderr} = await scanned(c);
	assert.deepEqual(tasks, [['kept', 'user', join(dir, 'kept.sh')]]);
	assert.doesNotMatch(stderr, /config/);
	assert.deepEqual(c.modes('ignored'), [], 'the task in the default folder never ran');
	const help = await c.tmpura(['-h']);
	assert.match(help.stdout, new RegExp(`^ +updateCheck true, tasksDir ${dir}$`, 'm'));
	assert.match(help.stdout, new RegExp(`^your tasks +${dir}/\\*\\.sh`, 'm'));
	assert.match(help.stdout, /\(in effect\)$/m);
});

for (const [name, content, message] of [
	['bad JSON', '{"updateCheck": false,', /not valid JSON/],
	['an unknown key', {updateChek: false}, /unknown key "updateChek"/],
	['a wrong type', {updateCheck: 'no'}, /"updateCheck" must be true or false/],
	['a relative tasksDir', {tasksDir: 'tasks'}, /"tasksDir" must be a path/],
	['not an object', '[]', /must be a JSON object/],
]) {
	test(`a config file with ${name} is reported, and tmpura runs with the defaults`, async t => {
		const c = makeCase(t);
		c.task('mine', {user: true});
		taskIn(c, 'elsewhere', join(c.home, 'elsewhere'));
		writeConfig(c, typeof content === 'string' ? content : {tasksDir: '~/elsewhere', ...content});
		const {tasks, stderr} = await scanned(c);
		assert.deepEqual(tasks, [['mine', 'user', join(c.home, '.config/tmpura/tasks/mine.sh')]], 'the default task folder');
		assert.ok(stderr.includes(`tmpura: ${configFile(c)}: `), stderr);
		assert.match(stderr, message);
		assert.match(stderr, /using the defaults/);
		const help = await c.tmpura(['-h']);
		assert.equal(help.code, 0);
		assert.match(help.stdout, /\(invalid: the defaults are used\)$/m);
	});
}

/** Runs a child that loads the staged update.ts with fetch stubbed: is the automatic check off, and does `tmpura update` check? */
const updateChild = async c => {
	const script = join(c.dir, 'update-child.mjs');
	writeFileSync(script, [
		"import {join} from 'node:path';",
		"import {pathToFileURL} from 'node:url';",
		'let fetched = 0;',
		"globalThis.fetch = async () => (fetched++, {ok: true, json: async () => ({version: '0.0.1'})});",
		"const u = await import(pathToFileURL(join(process.env.TMPURA_TEST_PKG, 'src/update.ts')).href);",
		'const autoOff = u.autoCheckOff();',
		'const code = await u.updateCommand(false);',
		'console.log(JSON.stringify({autoOff, fetched, code}));',
		'',
	].join('\n'));
	const r = await c.start(script).done;
	assert.equal(r.code, 0, r.stderr);
	return JSON.parse(r.stdout.trim().split('\n').at(-1));
};

test('updateCheck: false turns off the automatic check; tmpura update still checks', async t => {
	const c = makeCase(t);
	delete c.env.TMPURA_NO_UPDATE_CHECK;
	assert.deepEqual(await updateChild(c), {autoOff: false, fetched: 1, code: 0}, 'no config: the check is on');
	writeConfig(c, {updateCheck: false});
	assert.deepEqual(await updateChild(c), {autoOff: true, fetched: 1, code: 0}, 'off, and update checked by hand');
	writeConfig(c, {updateCheck: true});
	c.env.TMPURA_NO_UPDATE_CHECK = '1';
	assert.equal((await updateChild(c)).autoOff, true, 'the environment variable wins');
});
