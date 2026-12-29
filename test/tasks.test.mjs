// The task tools for agents: `tmpura task test` (syntax, meta, scan; never run), `tmpura tasks` (sources and
// overrides), and writing and deleting own tasks (src/tasks.ts): only in the user's task folder, with backups.

import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {MARK, makeCase, q, reportPair, reportPath} from './support/case.mjs';

/** A task file outside the task folders; it records its modes in calls/<id>.modes. body: the lines before task.sh. */
const draft = (c, id, body) => {
	const dir = join(c.dir, 'drafts');
	mkdirSync(dir, {recursive: true});
	const file = join(dir, `${id}.sh`);
	writeFileSync(file, [MARK, `printf '%s\\n' "\${1:-}" >>${q(join(c.dir, `calls/${id}.modes`))}`, ...body, 'source "$TMPURA_LIB/task.sh"', ''].join('\n'));
	return file;
};

const taskTest = async (c, file) => {
	const r = await c.tmpura(['task', 'test', file, '--json']);
	const doc = JSON.parse(r.stdout);
	assert.equal(doc.kind, 'task-test');
	return {code: r.code, doc};
};

test('task test passes a valid task, lists its items, and never calls run', async t => {
	const c = makeCase(t);
	const file = draft(c, 'good', [
		'TITLE="Good task"', 'RECOMMENDED=yes',
		`scan() { printf 'item\\t12\\tyes\\t%s\\t\\n' ${q(join(c.home, 'x/a'))}; item_cmd 5; note 'a remark'; }`,
		'run_item() { echo ran >&2; }',
	]);
	const {code, doc} = await taskTest(c, file);
	assert.equal(code, 0, JSON.stringify(doc.problems));
	assert.equal(doc.ok, true);
	assert.deepEqual(doc.problems, []);
	assert.equal(doc.meta.values.title, 'Good task');
	assert.deepEqual(doc.scan.items.map(i => [i.id, i.kb, i.recommended]), [[join(c.home, 'x/a'), 12, true], ['@', 5, true]]);
	assert.deepEqual(doc.scan.notes, ['a remark']);
	assert.deepEqual(c.modes('good'), ['meta', 'scan']);
	const text = await c.tmpura(['task', 'test', file]);
	assert.equal(text.code, 0);
	assert.match(text.stdout, /^ok \(run was not called/m);
});

test('task test reports a syntax error without running the task', async t => {
	const c = makeCase(t);
	const file = draft(c, 'broken', ['TITLE=broken', 'scan() { if true; then echo; }']);
	const {code, doc} = await taskTest(c, file);
	assert.equal(code, 1);
	assert.equal(doc.syntax.ok, false);
	assert.match(doc.problems[0], /^syntax: .*broken\.sh: \S+ 4: /, 'bash names the line (in the user\'s language)');
	assert.deepEqual(c.modes('broken'), [], 'neither meta nor scan ran');
});

test('task test reports a failing scan with its error', async t => {
	const c = makeCase(t);
	const file = draft(c, 'failing', ['TITLE=failing', "scan() { echo 'cannot read the cache' >&2; exit 3; }"]);
	const {code, doc} = await taskTest(c, file);
	assert.equal(code, 1);
	assert.equal(doc.scan.ok, false);
	assert.deepEqual(doc.problems, ['scan failed: cannot read the cache']);
	assert.deepEqual(c.modes('failing'), ['meta', 'scan']);
});

test('task test names every invalid protocol line and invalid meta', async t => {
	const c = makeCase(t);
	const a = join(c.home, 'x/a');
	const dotted = `${join(c.home, 'x')}/../y`;
	const file = draft(c, 'sloppy', [
		'TITLE=sloppy', 'SECTION=misc', 'TIMEOUT=soon',
		'scan() {',
		'  echo "debug output"',
		`  printf 'item\\t12\\tmaybe\\t%s\\t\\n' ${q(a)}`,
		`  printf 'item\\tbig\\tyes\\t%s\\t\\n' ${q(a)}`,
		"  printf 'item\\t1\\tno\\trelative/path\\t\\n'",
		`  printf 'item\\t1\\tno\\t%s\\t\\n' ${q(dotted)}`,
		`  printf 'item\\t1\\tno\\t%s\\n' ${q(a)}`,
		`  printf 'item\\t1\\tno\\t%s\\t\\n' ${q(a)}`,
		`  printf 'item\\t1\\tno\\t%s\\t\\n' ${q(a)}`,
		'}',
	]);
	const {code, doc} = await taskTest(c, file);
	assert.equal(code, 1);
	assert.deepEqual(doc.problems.filter(p => p.startsWith('meta')), [
		'meta: SECTION "misc" is not one of caches, installs, files, services',
		'meta: TIMEOUT "soon" must be a whole number of seconds',
	]);
	assert.deepEqual(doc.scan.invalidLines.map(l => [l.line, l.problem]), [
		[1, 'not an item, note, denied or restart line: print other output to stderr'],
		[2, 'recommended "maybe" must be yes, no or manual'],
		[3, 'size "big" must be a number of kB or -'],
		[4, 'item id "relative/path" must be an absolute path, @, @@<name> or @<name>'],
		[5, `item id "${dotted}" must not contain ..`],
		[6, 'an item line has 5 to 8 tab-separated fields, this one has 4'],
		[8, `item id "${a}" is listed twice`],
	]);
	assert.deepEqual(doc.scan.items.map(i => i.id), [a], 'line 7 is the one valid item');
	assert.deepEqual(c.modes('sloppy'), ['meta', 'scan']);
});

test('tasks lists both sources and marks an own task that replaces a built-in one', async t => {
	const c = makeCase(t);
	c.task('shared');
	c.task('builtin');
	c.task('shared', {user: true});
	c.task('mine', {user: true});
	const r = await c.tmpura(['tasks', '--json']);
	assert.equal(r.code, 0, r.stderr);
	const doc = JSON.parse(r.stdout);
	const own = join(c.home, '.config/tmpura/tasks');
	assert.deepEqual(doc.tasks.map(x => [x.id, x.source, x.overrides, x.overriddenBy]), [
		['builtin', 'built-in', null, null],
		['shared', 'built-in', null, join(own, 'shared.sh')],
		['mine', 'user', null, null],
		['shared', 'user', join(c.pkg, 'tasks/shared.sh'), null],
	]);
	assert.deepEqual(c.modes('shared'), [], 'listing runs no task code');
	const tested = await taskTest(c, join(own, 'shared.sh'));
	assert.equal(tested.doc.overrides, join(c.pkg, 'tasks/shared.sh'));
	assert.deepEqual(tested.doc.warnings, [`replaces the built-in task shared (${join(c.pkg, 'tasks/shared.sh')})`]);
	const text = await c.tmpura(['tasks']);
	assert.match(text.stdout, /^own +shared +.*\(replaces the built-in one\)$/m);
	assert.match(text.stdout, /^built-in +shared +.*\(replaced by your own\)$/m);
});

/** Runs operations of src/tasks.ts in a child: [["write", name, content] | ["delete", name] | ["read", name]]. */
const ops = async (c, list) => {
	const script = join(c.dir, 'tasks-child.mjs');
	writeFileSync(script, [
		"import {join} from 'node:path';",
		"import {pathToFileURL} from 'node:url';",
		"const t = await import(pathToFileURL(join(process.env.TMPURA_TEST_PKG, 'src/tasks.ts')).href);",
		'const out = [];',
		'for (const [op, ...args] of JSON.parse(process.argv[2])) {',
		'  try { out.push({ok: await {write: t.writeTask, delete: t.deleteTask, read: t.readTask}[op](...args)}); }',
		'  catch (e) { out.push({error: e.message}); }',
		'}',
		'console.log(JSON.stringify(out));',
		'',
	].join('\n'));
	const r = await c.start(script, [JSON.stringify(list)]).done;
	assert.equal(r.code, 0, r.stderr);
	return JSON.parse(r.stdout.trim().split('\n').at(-1));
};

const script = (title, scan = ':') => `${MARK}\nTITLE=${q(title)}\nscan() { ${scan}; }\nsource "$TMPURA_LIB/task.sh"\n`;

test('write_task refuses any name that is not a plain file name in the task folder', async t => {
	const c = makeCase(t);
	const own = join(c.home, '.config/tmpura/tasks');
	const names = ['../evil', '..', 'a/b', '/etc/evil', `${c.outside}/evil`, '.hidden', '', 'a b', 'x.sh/..', '~/evil', 'evil.txt'];
	const results = await ops(c, names.map(n => ['write', n, script('evil')]));
	for (const [n, r] of names.map((n, i) => [n, results[i]])) assert.match(r.error ?? '', /^not a task name: /, `name ${JSON.stringify(n)}`);
	assert.deepEqual(readdirSync(own), []);
	assert.deepEqual(readdirSync(c.outside), []);
	assert.ok(!existsSync(join(c.home, '.config/tmpura/evil.sh')));

	const target = join(c.kept, 'target.sh'); // inside the case folder, and a fixture, or the guard refuses to start
	writeFileSync(target, script('original'));
	symlinkSync(target, join(own, 'linked.sh'));
	const [linked] = await ops(c, [['write', 'linked', script('through a link')]]);
	assert.match(linked.error, /is a symlink/);
	assert.equal(readFileSync(target, 'utf8'), script('original'), 'nothing written through the symlink');
});

test('write_task writes, tests and keeps the previous version; delete_task removes only own tasks', async t => {
	const c = makeCase(t);
	c.task('npm_like'); // a built-in task
	const own = join(c.home, '.config/tmpura/tasks');
	const v1 = script('Version one', `printf 'item\\t1\\tno\\t%s\\t\\n' ${q(join(c.home, 'x/a'))}`);
	const v2 = script('Version two');
	const [created, updated, overriding] = await ops(c, [['write', 'mine', v1], ['write', 'mine.sh', v2], ['write', 'npm_like', v2]]);

	assert.equal(created.ok.file, join(own, 'mine.sh'));
	assert.equal(created.ok.created, true);
	assert.equal(created.ok.backup, null);
	assert.equal(created.ok.script, v1);
	assert.equal(created.ok.test.ok, true, JSON.stringify(created.ok.test.problems));
	assert.deepEqual(created.ok.test.scan.items.map(i => i.id), [join(c.home, 'x/a')]);

	assert.equal(updated.ok.created, false);
	assert.equal(readFileSync(updated.ok.backup, 'utf8'), v1, 'the backup holds the previous version');
	assert.ok(updated.ok.backup.startsWith(join(c.home, '.config/tmpura/task-backups/mine.')));
	assert.match(updated.ok.diff, /^-TITLE='Version one'$/m);
	assert.match(updated.ok.diff, /^\+TITLE='Version two'$/m);
	assert.equal(readFileSync(join(own, 'mine.sh'), 'utf8'), v2);

	assert.equal(overriding.ok.overrides, join(c.pkg, 'tasks/npm_like.sh'), 'an override is reported');
	assert.deepEqual(overriding.ok.test.warnings, [`replaces the built-in task npm_like (${join(c.pkg, 'tasks/npm_like.sh')})`]);

	const [read, deleted, builtIn, missing] = await ops(c, [['read', 'npm_like'], ['delete', 'mine'], ['delete', 'npm_like'], ['delete', 'npm_like']]);
	assert.equal(read.ok.source, 'user', 'read gives the own task that replaces the built-in one');
	assert.equal(read.ok.script, v2);
	assert.ok(!existsSync(join(own, 'mine.sh')));
	assert.equal(readFileSync(deleted.ok.backup, 'utf8'), v2, 'a deleted task is kept as a backup');
	assert.equal(builtIn.ok.restores, join(c.pkg, 'tasks/npm_like.sh'));
	assert.match(missing.error, /^no own task npm_like .*built-in tasks cannot be deleted/);
	assert.ok(existsSync(join(c.pkg, 'tasks/npm_like.sh')), 'the built-in task is untouched');
	assert.deepEqual(c.modes('npm_like'), [], 'no built-in task code ran');
});

test('a scan that fails after task.sh helpers is a scan error in a headless run, its report and task test', async t => {
	const c = makeCase(t);
	c.task('broken', {scan: 'children "$IN" | sized; ls "$IN/missing" >/dev/null'});
	c.input('broken', 'item');
	const r = await c.tmpura(['--headless']);
	assert.equal(r.code, 1, r.stdout);
	const report = reportPair(reportPath(r.stdout));
	assert.deepEqual(report.scanErrors.map(e => e.task), ['broken']);
	assert.match(report.scanErrors[0].error, /missing/);
	const {code, doc} = await taskTest(c, join(c.pkg, 'tasks/broken.sh'));
	assert.equal(code, 1);
	assert.match(doc.problems[0], /^scan failed: .*missing/);
});

test('tmpura and task test reject the same malformed scan lines and invalid meta with the same message', async t => {
	const c = makeCase(t);
	c.task('mixed', {scan: 'children "$IN" | sized; printf "item\\tbig\\tyes\\t/x\\t\\n"'});
	c.input('mixed', 'ok');
	writeFileSync(join(c.pkg, 'tasks/badmeta.sh'), [MARK, 'TITLE=badmeta', 'SECTION=misc', 'scan() { :; }', 'source "$TMPURA_LIB/task.sh"', ''].join('\n'));
	const scan = await c.tmpura(['scan', '--json']);
	const errors = Object.fromEntries(JSON.parse(scan.stdout).tasks.map(x => [x.id, x.error]));
	assert.equal(errors.mixed, 'scan line 2: size "big" must be a number of kB or -: "item\\tbig\\tyes\\t/x\\t"');
	assert.equal(errors.badmeta, 'meta: SECTION "misc" is not one of caches, installs, files, services');
	assert.deepEqual((await taskTest(c, join(c.pkg, 'tasks/mixed.sh'))).doc.problems, [errors.mixed]);
	assert.deepEqual((await taskTest(c, join(c.pkg, 'tasks/badmeta.sh'))).doc.problems, [errors.badmeta]);
	assert.ok(!c.modes('badmeta').includes('scan'), 'a task with invalid meta is not scanned');
});

test('every built-in task passes task test with an empty HOME and only the system tools', async t => {
	const c = makeCase(t);
	const dir = join(c.dir, 'builtin');
	mkdirSync(dir);
	const repo = join(import.meta.dirname, '../tasks');
	const files = readdirSync(repo).filter(f => f.endsWith('.sh'));
	for (const f of files) writeFileSync(join(dir, f), readFileSync(join(repo, f)));
	c.env.PATH = `${c.bin}:/usr/bin:/bin:/usr/sbin:/sbin`; // task.sh still adds Homebrew's folders
	const results = await Promise.all(files.map(f => taskTest(c, join(dir, f))));
	for (const [i, {doc}] of results.entries()) assert.deepEqual(doc.problems, [], files[i]);
});

test('cache_vscode offers the downloaded extension packages, not the installed extensions or settings', async t => {
	const c = makeCase(t);
	c.builtIn('cache_vscode');
	c.stub('pgrep', 'exit 1'); // VS Code is not running
	const code = join(c.home, 'Library/Application Support/Code');
	const file = (dir, name) => {
		mkdirSync(dir, {recursive: true});
		writeFileSync(join(dir, name), 'x');
		return join(dir, name);
	};
	const cached = [file(join(code, 'Cache'), 'data'), file(join(code, 'CachedData'), 'abc'), file(join(code, 'CachedExtensionVSIXs'), 'pub.ext-1.0.0')];
	file(join(code, 'User'), 'settings.json');
	file(join(c.home, '.vscode/extensions/pub.ext-1.0.0'), 'package.json');
	const {doc} = await taskTest(c, join(c.pkg, 'tasks/cache_vscode.sh'));
	assert.deepEqual(doc.problems, []);
	assert.deepEqual(doc.scan.items.map(i => i.id).sort(), cached.sort());
});

test('every built-in task has a risk note (meta riskNote)', () => {
	const repo = join(import.meta.dirname, '..');
	const missing = readdirSync(join(repo, 'tasks')).filter(f => f.endsWith('.sh')).filter(f => {
		const meta = spawnSync('bash', [join(repo, 'tasks', f), 'meta'], {encoding: 'utf8', env: {...process.env, TMPURA_LIB: join(repo, 'lib')}}).stdout;
		return !/^riskNote\t\S/m.test(meta);
	});
	assert.deepEqual(missing, []);
});

test('write_task tests a draft first: a failing task is not activated and the active version stays', async t => {
	const c = makeCase(t);
	const own = join(c.home, '.config/tmpura/tasks');
	const good = script('Good');
	const bad = script('Bad', "echo 'broken' >&2; return 1");
	const [created, failedUpdate, failedNew] = await ops(c, [['write', 'mine', good], ['write', 'mine', bad], ['write', 'other', bad]]);
	assert.equal(created.ok.activated, true);
	assert.equal(failedUpdate.ok.activated, false);
	assert.equal(failedUpdate.ok.created, false);
	assert.equal(failedUpdate.ok.backup, null);
	assert.deepEqual(failedUpdate.ok.test.problems, ['scan failed: broken']);
	assert.match(failedUpdate.ok.diff, /^\+TITLE='Bad'$/m, 'the diff against the active version');
	assert.equal(readFileSync(join(own, 'mine.sh'), 'utf8'), good, 'the active version stays');
	assert.equal(failedNew.ok.activated, false);
	assert.deepEqual(readdirSync(own), ['mine.sh'], 'a failing new task is not created');
	assert.deepEqual(readdirSync(join(c.dir, 'tmp')).filter(f => f.startsWith('tmpura-task-')), [], 'no draft is left');
});
