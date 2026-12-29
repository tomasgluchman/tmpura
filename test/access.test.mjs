// What tmpura says when it cannot see something: folders macOS blocks, items it can read only in part, an
// analysis that breaks off. Plus the hidden folders of the analysis and what "fills up again" means.

import assert from 'node:assert/strict';
import {chmodSync, mkdirSync, readFileSync, truncateSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {test} from 'node:test';
import {MARK, makeCase, q} from './support/case.mjs';

const REPO = join(import.meta.dirname, '..');
const asRoot = process.getuid() === 0 && 'root can read every folder';
/** Runs fn while a folder has no read permission, as macOS privacy protection does. */
const blocked = async (dir, fn) => {
	chmodSync(dir, 0o000);
	try {
		await fn();
	} finally {
		chmodSync(dir, 0o755);
	}
};
const file = (path, text = 'x'.repeat(8192)) => (mkdirSync(dirname(path), {recursive: true}), writeFileSync(path, text), path);
const analyzer = c => join(c.pkg, `lib/analyze-${process.platform}.sh`);

test('a blocked folder is "no access", not "nothing": in the scan, its JSON and the findings', {skip: asRoot}, async t => {
	const c = makeCase(t);
	c.builtIn('downloads_old');
	c.builtIn('trash');
	for (const d of ['Downloads', '.Trash']) mkdirSync(join(c.home, d));
	for (const id of ['downloads_old', 'trash']) { // on any platform
		const f = join(c.pkg, 'tasks', `${id}.sh`);
		writeFileSync(f, readFileSync(f, 'utf8').replace('OS=darwin', ''));
	}
	const downloads = join(c.home, 'Downloads');
	await blocked(downloads, async () => {
		const r = await c.tmpura(['scan', '--json']);
		assert.equal(r.code, 0, r.stderr);
		const doc = JSON.parse(r.stdout);
		assert.deepEqual(Object.fromEntries(doc.tasks.map(x => [x.id, x.denied])), {downloads_old: [downloads], trash: []});
		const text = await c.tmpura(['scan']);
		assert.match(text.stdout, /\[downloads_old\]: no access/);
		const report = await c.tmpura(['--headless']);
		assert.equal(report.code, 0, report.stderr);
		assert.match(report.stdout, /! No access to 1 folder/);
		assert.match(report.stdout, /Full Disk Access/);
	});
});

test('an item that is partly unreadable is not recommended and says why', {skip: asRoot}, async t => {
	const c = makeCase(t);
	c.task('part');
	const whole = join(c.inputs('part'), 'item');
	const partly = join(c.inputs('part'), 'item2');
	file(join(whole, 'a'));
	file(join(partly, 'secret/a'));
	await blocked(join(partly, 'secret'), async () => {
		const items = Object.fromEntries((await c.bash('part', 'scan')).lines.map(([, , rec, id, , , detail]) => [id, [rec, detail]]));
		assert.deepEqual(items[whole], ['yes', undefined]);
		assert.equal(items[partly][0], 'no');
		assert.match(items[partly][1], /cannot be read/);
	});
});

test('a command item measured with dir_kb: partly unreadable is not recommended, and only that item', {skip: asRoot}, async t => {
	const c = makeCase(t);
	const d = c.inputs('cmd');
	c.task('cmd', {scan: 'member_cmd part Part "$(dir_kb "$IN/part")" yes "a detail"; member_cmd whole Whole "$(dir_kb "$IN/whole")" yes; option_cmd opt Opt "$(dir_kb "$IN/part")"; item_cmd "$(dir_kb "$IN/part")"; member_cmd none None "$(dir_kb "$IN/none")" yes'});
	for (const p of ['part/a', 'part/secret/a', 'whole/a']) file(join(d, p));
	await blocked(join(d, 'part/secret'), async () => {
		const items = Object.fromEntries((await c.bash('cmd', 'scan')).lines.map(([, , rec, id, , , detail]) => [id, [rec, detail]]));
		const partly = 'part of it cannot be read, so the size is a minimum and cleaning it can fail';
		assert.deepEqual(items, {'@@part': ['no', `a detail; ${partly}`], '@@whole': ['yes', ''], '@opt': ['no', partly], '@': ['no', partly]});
	});
});

test('a scan that failed: neither level selects its items, in the item list either', async t => {
	const c = makeCase(t);
	c.task('broken', {scan: 'children "$IN" | sized; return 1'});
	c.task('fine');
	const items = [c.input('broken', 'a'), c.input('fine', 'b')];
	for (const level of ['recommended', 'all']) {
		const e = c.engine({dryRun: true, origin: {via: 'dashboard'}});
		await e.event('scanned');
		e.send({level, only: items});
		assert.deepEqual((await e.event('done')).items.map(i => [i.task, i.status]).sort(), [['broken', 'pending'], ['fine', 'ok']], level);
	}
	const e = c.engine({dryRun: true, origin: {via: 'dashboard'}});
	await e.event('scanned');
	e.send({level: 'all', only: []});
	assert.ok((await e.event('done')).items.every(i => i.status === 'pending'), 'items the list does not show stay as they are');
});

test('no level selects items of a scan that fails later, nor the rest of one after an item of it was run by hand', async t => {
	const c = makeCase(t);
	c.task('broken', {scan: 'children "$IN" | sized; sleep 0.5; return 1'});
	const [a, b] = [c.input('broken', 'a'), c.input('broken', 'b')];
	for (const level of ['recommended', 'all']) {
		const e = c.engine({dryRun: true, origin: {via: 'dashboard'}, early: level});
		assert.deepEqual((await e.event('scanned')).items.map(i => i.selected), [false, false], `${level} during the scan`);
		e.send({select: [a], then: level});
		const items = Object.fromEntries((await e.event('done')).items.map(i => [i.id, [i.status, i.selected]]));
		assert.deepEqual(items, {[a]: ['ok', false], [b]: ['pending', false]}, `${level} after the run`);
	}
});

test('an option that includes the own item of its task: totals count it once, in whatever order the scan prints them', async t => {
	const c = makeCase(t);
	const [option, own] = ['option_cmd all Deep 200 yes', 'item_cmd 100'];
	const link = items => items.map(i => [i.id, i.includes]).sort();
	for (const scan of [`${option}; ${own}`, `${own}; ${option}`]) {
		c.task('deep', {scan});
		const doc = JSON.parse((await c.tmpura(['scan', '--json'])).stdout);
		assert.deepEqual([link(doc.tasks[0].items), doc.estimate.all.kb], [[['@', null], ['@all', '@']], 200], scan);
		const test = JSON.parse((await c.tmpura(['task', 'test', join(c.pkg, 'tasks/deep.sh'), '--json'])).stdout);
		assert.deepEqual(link(test.scan.items), [['@', null], ['@all', '@']], scan);
	}
	c.task('deep', {scan: option});
	assert.equal(JSON.parse((await c.tmpura(['scan', '--json'])).stdout).tasks[0].items[0].includes, null);
});

test('an analysis that breaks off says so and exits 1; the findings before it stay', async t => {
	const c = makeCase(t);
	writeFileSync(analyzer(c), `${MARK}\nprintf 'block\\tinfo\\tFirst\\n'\necho 'disk gone' >&2\nexit 4\n`);
	const r = await c.tmpura(['analyze', '--json']);
	assert.equal(r.code, 1);
	const {findings} = JSON.parse(r.stdout);
	assert.deepEqual(findings.map(f => [f.level, f.title]), [['warn', 'The analysis is incomplete'], ['info', 'First']]);
	assert.match(findings[0].text[0], /disk gone/);
	assert.match((await c.tmpura(['analyze'])).stdout, /! The analysis is incomplete\n    .*disk gone/);
	const headless = await c.tmpura(['--headless']);
	assert.match(headless.stdout, /disk gone/);
	const id = JSON.parse((await c.tmpura(['reports', '--json'])).stdout).reports[0].id;
	assert.match((await c.tmpura(['report', id])).stdout, /disk gone/);
});

test('refills: the default of the section, the task\'s own value, and one member of a task', async t => {
	const c = makeCase(t);
	const scan = [
		"REFILLS=yes member_cmd cache 'A cache' 10 yes",
		"member_cmd old 'An old version' 30 yes",
	].join('; ');
	c.task('mixed', {scan: `SECTION=installs; ${scan}`});
	const f = join(c.pkg, 'tasks/mixed.sh');
	writeFileSync(f, readFileSync(f, 'utf8').replace('RECOMMENDED=yes', 'RECOMMENDED=yes\nSECTION=installs'));
	c.task('cache', {scan: 'item_cmd 5'});
	const doc = JSON.parse((await c.tmpura(['scan', '--json'])).stdout);
	assert.deepEqual(doc.tasks.flatMap(x => x.items.map(i => [i.id, i.refills])).sort(), [['@', true], ['@@cache', true], ['@@old', false]]);
	assert.equal(doc.estimate.recommended.kb, 45);
	assert.equal(doc.estimate.recommended.refillsKb, 15);
});

/** The real analysis script with fake system tools; du says every path has 2 GB. */
function analysisCase(t, uptimeDays = 1) {
	const c = makeCase(t);
	const boot = Math.floor(Date.now() / 1000) - uptimeDays * 86400;
	c.stub('sysctl', `case "$*" in *memsize*) echo 17179869184 ;; *boottime*) echo '{ sec = ${boot}, usec = 0 } x' ;; *) echo 'total = 0.00M  used = 0.00M  free = 0.00M' ;; esac`);
	c.stub('vm_stat', "echo 'Anonymous pages: 1000.'");
	c.stub('pagesize', 'echo 16384');
	for (const name of ['memory_pressure', 'tmutil', 'docker', 'brew']) c.stub(name, 'exit 1');
	c.stub('du', 'for p; do case "$p" in -*) ;; *) printf \'2097152\\t%s\\n\' "$p" ;; esac; done');
	return {
		c,
		blocks: async () => {
			writeFileSync(join(c.pkg, 'tasks/analysis.sh'), readFileSync(join(REPO, 'lib/analyze-darwin.sh'), 'utf8'));
			const r = await c.bash('analysis', 'scan');
			assert.equal(r.code, 0);
			const list = [];
			for (const [kind, a, b] of r.lines) kind === 'block' ? list.push({title: b, rows: [], cmd: ''}) : kind === 'row' ? list.at(-1).rows.push(b) : kind === 'cmd' ? (list.at(-1).cmd = a) : 0;
			return list;
		},
	};
}

test('the analysis lists large hidden folders, and large files in hidden folders of projects', async t => {
	const {c, blocks} = analysisCase(t);
	const h = p => join(c.home, p);
	for (const p of ['.ollama/models/blob', '.cache/huggingface/x', '.local/share/tool/x', '.Trash/x', 'Library/x', 'work/app/node_modules/x', 'work/app/.venv/x', 'work/movie']) {
		file(h(p), '');
		truncateSync(h(p), 1.5 * 2 ** 30); // sparse: takes no space
	}
	const list = await blocks();
	const rows = title => list.find(b => b.title.startsWith(title)).rows;
	const hidden = rows('Largest hidden folders');
	for (const p of ['.ollama', '.cache/huggingface', '.local/share/tool']) assert.ok(hidden.includes(h(p)), p);
	for (const p of ['.Trash', '.cache', '.local', '.local/share']) assert.ok(!hidden.includes(h(p)), `${p} is not listed as a whole`);
	assert.deepEqual(rows('Files over 1 GB').sort(), [h('work/app/.venv/x'), h('work/movie')]);
});

test('the restart command lets apps ask to save: never shutdown', async t => {
	const {blocks} = analysisCase(t, 30);
	const restart = (await blocks()).find(b => b.title.startsWith('Running for 30 days'));
	assert.equal(restart.cmd, `osascript -e 'tell application "System Events" to restart'`);
});

test('a stuck audio or Bluetooth service: the analysis gives the sudo command to copy, only while it is stuck', async t => {
	const {c, blocks} = analysisCase(t);
	const sudo = async () => (await blocks()).map(b => b.cmd).filter(x => x.startsWith('sudo'));
	// In some languages ps writes 9,5 unless LC_ALL=C.
	const ps = (audio, bluetooth) => c.stub('ps', `case "$*" in *pcpu=,comm=*) printf '%5s %s\\n' ${audio} coreaudiod ${bluetooth} bluetoothd 99.0 'other bluetoothd' | { [ "\${LC_ALL:-}" = C ] && cat || tr . ,; } ;; esac`);
	ps('9.5', '80.0');
	assert.deepEqual(await sudo(), []);
	c.task('dock', {scan: 'hot coreaudiod && item_cmd || return 0'});
	assert.deepEqual((await c.bash('dock', 'scan')).lines.filter(l => l[0]), []);
	ps('95.5', '3.0');
	assert.equal((await c.bash('dock', 'scan')).lines.length, 1);
	assert.deepEqual(await sudo(), ['sudo killall coreaudiod']);
	ps('95.5', '120.1');
	assert.deepEqual(await sudo(), ['sudo killall coreaudiod', 'sudo pkill -x bluetoothd']);
});
