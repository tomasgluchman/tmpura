// JSON output of the subcommands, read through a real pipe: the whole stdout is one JSON document and
// progress goes to stderr. The scan estimate per level against hand-counted fixtures.

import assert from 'node:assert/strict';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {FINDING, makeCase} from './support/case.mjs';

/** Runs a subcommand with --json; checks the exit code, schema and kind; returns the document and stderr. */
const jsonOf = async (c, args, kind, opts) => {
	const r = await c.tmpura([...args, '--json'], opts);
	assert.equal(r.code, 0, `${args.join(' ')}: ${r.stderr}`);
	const doc = JSON.parse(r.stdout);
	assert.equal(doc.schema, 1);
	assert.equal(doc.kind, kind);
	return {doc, stderr: r.stderr};
};

test('every subcommand prints one JSON document on stdout and progress on stderr', async t => {
	const c = makeCase(t);
	c.task('j');
	const item = c.input('j', 'item');

	const scan = await jsonOf(c, ['scan'], 'scan');
	assert.deepEqual(scan.doc.tasks.map(x => [x.id, x.items.map(i => i.id)]), [['j', [item]]]);
	assert.match(scan.stderr, /== scan/);

	const analysis = await jsonOf(c, ['analyze'], 'analysis');
	assert.deepEqual(analysis.doc.findings, [FINDING]);
	assert.match(analysis.stderr, /== analysis/);

	const selection = JSON.stringify([{task: 'j', id: item}]);
	const dry = await jsonOf(c, ['clean', '--select', '-', '--dry-run'], 'report', {input: selection});
	assert.match(dry.stderr, /== cleanup \(dry run\)/);
	const real = await jsonOf(c, ['clean', '--plan', dry.doc.id], 'report');
	assert.match(real.stderr, new RegExp(`== cleanup, plan ${dry.doc.id}`));
	assert.deepEqual(c.calls('j'), [item]);

	const reports = await jsonOf(c, ['reports'], 'reports');
	assert.deepEqual(reports.doc.reports.map(r => [r.id, r.dryRun, Boolean(r.plan)]), [[real.doc.id, false, false], [dry.doc.id, true, true]]);
	assert.equal((await jsonOf(c, ['report'], 'report')).doc.id, real.doc.id);
	assert.equal((await jsonOf(c, ['report', dry.doc.id], 'report')).doc.id, dry.doc.id);

	const log = await jsonOf(c, ['log', '--date', real.doc.started.slice(0, 10)], 'log'); // the real run's daily log (UTC date)
	assert.ok(log.doc.lines.some(l => l.endsWith(`== cleanup, plan ${dry.doc.id} ==`)), log.doc.lines.join('\n'));
});

test('an output over 1 MiB arrives whole through the pipe', async t => {
	const c = makeCase(t);
	const count = 20000;
	const line = n => `12:00:00 fixture log line ${String(n).padStart(6, '0')} ${'.'.repeat(40)}`;
	mkdirSync(c.logs, {recursive: true});
	writeFileSync(join(c.logs, '2026-01-02.log'), `${Array.from({length: count}, (_, n) => line(n)).join('\n')}\n`);
	const r = await c.tmpura(['log', '--date', '2026-01-02', '--json']);
	assert.equal(r.code, 0, r.stderr);
	assert.ok(r.stdout.length > 1024 * 1024, `${r.stdout.length} bytes`);
	const doc = JSON.parse(r.stdout);
	assert.equal(doc.lines.length, count);
	assert.equal(doc.lines.at(-1), line(count - 1));
});

test('the scan estimate per level matches the hand-counted fixtures', async t => {
	const c = makeCase(t);
	// recommended: a (100) and the command "@" (unknown size): 2 items, 100 kB, 1 of unknown size
	// all: also c (30), the options @deep (20) and @deeper (unknown) and the user task's x (7): 6 items, 157 kB, 2 unknown
	// never: b (in use) and z (its task's scan failed)
	c.task('e1', {scan: [
		`printf 'item\\t100\\tyes\\t%s\\t\\n' "$IN/a"`,
		`printf 'item\\t50\\tyes\\t%s\\tHolder\\n' "$IN/b"`,
		`printf 'item\\t30\\tno\\t%s\\t\\n' "$IN/c"`,
		'item_cmd',
		"option_cmd deep 'deeper clean' 20",
		"option_cmd deeper 'deepest clean'",
	].join('; ')});
	c.task('e2', {recommended: false, user: true, scan: `printf 'item\\t7\\tno\\t%s\\t\\n' "$IN/x"`});
	c.task('e3', {scan: `printf 'item\\t1000\\tyes\\t%s\\t\\n' "$IN/z"; echo 'fixture scan failure' >&2; exit 3`});
	const r = await c.tmpura(['scan', '--json']);
	assert.equal(r.code, 1, 'a failed scan makes the exit code 1');
	const doc = JSON.parse(r.stdout);
	assert.deepEqual(doc.estimate, {
		recommended: {items: 2, kb: 100, refillsKb: 100, unknownSize: 1},
		all: {items: 6, kb: 157, refillsKb: 157, unknownSize: 2},
	});
	assert.equal(doc.tasks.find(x => x.id === 'e3').error, 'fixture scan failure');
});

test('-h prints the paths an agent needs, and the package ships the guides', async t => {
	const c = makeCase(t);
	const r = await c.tmpura(['-h']);
	assert.equal(r.code, 0, r.stderr);
	for (const [label, file] of [['agent guide', 'AGENT_GUIDE.md'], ['agent skill', 'skills/tmpura/SKILL.md'], ['JSON formats', 'JSON.md']])
		assert.match(r.stdout, new RegExp(`^${label} +${join(c.pkg, file)}`, 'm'));
	assert.match(r.stdout, /how to write one: .*\/TASKS\.md\)$/m);
	const pkg = JSON.parse(readFileSync(join(import.meta.dirname, '../package.json'), 'utf8'));
	for (const file of ['AGENT_GUIDE.md', 'JSON.md', 'TASKS.md']) {
		assert.ok(pkg.files.includes(file), `${file} is in package.json "files"`);
		assert.ok(existsSync(join(import.meta.dirname, '..', file)), `${file} exists`);
	}
});

test('manual items are selected by no level, only by name; members of a task follow their own mark', async t => {
	const c = makeCase(t);
	c.task('group', {scan: [
		`printf 'item\\t10\\tyes\\t@@a\\t\\tA\\n'`, `printf 'item\\t20\\tno\\t@@b\\t\\tB\\twhy b\\n'`,
		`printf 'item\\t40\\tmanual\\t@@c\\t\\tC\\tgone for good\\n'`,
	].join('; ')});
	const {doc} = await jsonOf(c, ['scan'], 'scan');
	assert.deepEqual(doc.tasks[0].items.map(i => [i.id, i.recommended, i.manual, i.option, i.detail]).sort(), [
		['@@a', true, false, false, ''], ['@@b', false, false, false, 'why b'], ['@@c', false, true, false, 'gone for good'],
	]);
	assert.deepEqual([doc.estimate.recommended.kb, doc.estimate.all.kb], [10, 30]);
	const all = await c.tmpura(['--headless', '--dry-run', '--level', 'all']);
	assert.equal(all.code, 0, all.stderr);
	assert.match(all.stdout, /selected 2 item\(s\) \(all\)/);
	const dry = await jsonOf(c, ['clean', '--select', '-', '--dry-run'], 'report', {input: JSON.stringify([{task: 'group', id: '@@c'}])});
	assert.deepEqual(dry.doc.items.map(i => [i.id, i.status, i.manual, i.detail]), [['@@c', 'ok', true, 'gone for good']]);
});
