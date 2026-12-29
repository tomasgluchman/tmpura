// Reports of dry, real and scan-only runs: the .txt and .json pair agree, a failing item does not stop the
// next one, and startedBy names the entry point. (The dashboard's startedBy: engine.test.mjs.)

import assert from 'node:assert/strict';
import {chmodSync, existsSync, mkdirSync, readdirSync, renameSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {FINDING, makeCase, outcomes, reportPair, reportPath} from './support/case.mjs';

test('dry and real run reports of the CLI agree, and a failing item does not stop the next one', async t => {
	const c = makeCase(t);
	c.task('r');
	// Sizes set the run order: ok1, fail-x, ok2, gone.
	const [ok1, fail, ok2, gone] = [['ok1', 16], ['fail-x', 12], ['ok2', 8], ['gone', 4]].map(([n, kb]) => c.input('r', n, kb));
	const dry = await c.tmpura(['clean', '--select', '-', '--dry-run', '--json'], {input: JSON.stringify([ok1, fail, ok2, gone].map(id => ({task: 'r', id})))});
	assert.equal(dry.code, 0, dry.stderr);
	const dryReport = reportPair(join(c.reports, `tmpura-${JSON.parse(dry.stdout).id}.txt`));
	assert.deepEqual(dryReport.startedBy, {via: 'cli'});
	assert.deepEqual(Object.values(outcomes(dryReport.items)).map(([s]) => s), ['ok', 'ok', 'ok', 'ok']);

	renameSync(gone, join(c.kept, 'gone'));
	const real = await c.tmpura(['clean', '--plan', dryReport.id, '--json']);
	assert.equal(real.code, 1, 'a failed item makes the exit code 1');
	const report = reportPair(join(c.reports, `tmpura-${JSON.parse(real.stdout).id}.txt`));
	assert.deepEqual(outcomes(report.items), {
		[ok1]: ['ok', null],
		[fail]: ['failed', 'fixture failure'],
		[ok2]: ['ok', null],
		[gone]: ['skipped', 'changed since plan: no longer found by the scan'],
	});
	assert.deepEqual(c.calls('r'), [ok1, fail, ok2]);
	assert.deepEqual(c.movedFiles('r'), ['ok1', 'ok2']);
	assert.deepEqual(report.startedBy, {via: 'cli'});
	assert.deepEqual(report.summary.cleaned, {items: 2, expectedKb: 24, refillsKb: 24});
});

test('headless with nothing selected writes a scan-only report and runs nothing', async t => {
	const c = makeCase(t);
	c.task('s');
	const item = c.input('s', 'item');
	const r = await c.tmpura(['--headless', '--level', 'none']);
	assert.equal(r.code, 0, r.stderr);
	const report = reportPair(reportPath(r.stdout));
	assert.equal(report.scanOnly, true);
	assert.deepEqual(report.startedBy, {via: 'headless', terminal: false, level: 'none'});
	assert.deepEqual(report.findings, [FINDING]);
	assert.deepEqual(outcomes(report.items), {[item]: ['found', null]});
	assert.equal(report.plan.created, null);
	assert.deepEqual(c.modes('s'), ['meta', 'scan']);
	assert.deepEqual(c.calls('s'), []);
});

test('without --run, tmpura without a terminal and tmpura --headless clean nothing and write a scan-only report', async t => {
	const c = makeCase(t);
	c.task('rec');
	c.task('opt', {recommended: false});
	const files = [c.input('rec', 'rec'), c.input('opt', 'opt')];
	const before = c.snapshot(files);
	for (const args of [[], ['--headless'], ['--headless', '--level', 'all']]) {
		const r = await c.tmpura(args); // stdin and stdout are pipes: headless
		assert.equal(r.code, 0, r.stderr);
		const report = reportPair(reportPath(r.stdout));
		assert.equal(report.scanOnly, true, `${args}`);
		assert.match(r.stderr, /nothing cleaned\. To clean: tmpura --headless --run/);
	}
	assert.deepEqual(c.calls('rec'), []);
	assert.deepEqual(c.calls('opt'), []);
	assert.deepEqual(c.contents(files), before);
});

test('with only stdin or only stdout redirected, plain tmpura cleans nothing', async t => {
	const c = makeCase(t);
	c.task('rec');
	const rec = c.input('rec', 'rec');
	const before = c.snapshot([rec]);
	for (const redirect of ['stdin', 'stdout']) {
		const r = await c.terminal([], redirect);
		const output = r.stdout.replaceAll('\r', '');
		assert.equal(r.code, 0, output);
		assert.equal(reportPair(reportPath(output)).scanOnly, true, redirect);
	}
	assert.deepEqual(c.calls('rec'), []);
	assert.deepEqual(c.contents([rec]), before);
});

test('--headless --run cleans the recommended items, --run --level all every item', async t => {
	const c = makeCase(t);
	c.task('rec');
	c.task('opt', {recommended: false});
	const rec = c.input('rec', 'rec');
	const opt = c.input('opt', 'opt');
	const before = c.snapshot([opt]);
	const r = await c.tmpura(['--headless', '--run']);
	assert.equal(r.code, 0, r.stdout);
	const report = reportPair(reportPath(r.stdout));
	assert.deepEqual(report.startedBy, {via: 'headless', terminal: false, level: 'recommended'});
	assert.deepEqual(outcomes(report.items), {[rec]: ['ok', null]});
	assert.deepEqual(c.calls('opt'), []);
	assert.deepEqual(c.contents([opt]), before);

	const all = await c.tmpura(['--headless', '--run', '--level', 'all']);
	assert.equal(all.code, 0, all.stdout);
	assert.deepEqual(outcomes(reportPair(reportPath(all.stdout)).items), {[opt]: ['ok', null]});
	assert.deepEqual(c.movedFiles('opt'), ['opt']);
});

test('--run without --headless, with --dry-run or with a subcommand is a usage error', async t => {
	const c = makeCase(t);
	c.task('rec');
	c.input('rec', 'rec');
	for (const args of [['--run'], ['--headless', '--run', '--dry-run'], ['scan', '--run']]) {
		const r = await c.tmpura(args);
		assert.equal(r.code, 2, `${args}: ${r.stderr}`);
	}
	assert.deepEqual(c.modes('rec'), []);
});

test('a headless run whose report could not be saved exits 1 and says so', async t => {
	const c = makeCase(t);
	c.task('rec');
	const rec = c.input('rec', 'rec');
	mkdirSync(c.reports, {recursive: true});
	chmodSync(c.reports, 0o500); // stays empty, so the case's removal still works
	for (const args of [['--headless', '--run'], ['--headless']]) {
		const r = await c.tmpura(args);
		assert.equal(r.code, 1, `${args}: ${r.stdout}`);
		assert.match(r.stdout, /! report not saved/);
		assert.match(r.stderr, /the report was not saved/);
	}
	assert.deepEqual(c.calls('rec'), [rec], 'the run itself went ahead');
	assert.ok(readdirSync(c.logs).some(f => f.endsWith('.log')), 'the daily log was written');
	assert.equal(existsSync(c.reports) && readdirSync(c.reports).length, 0);
});
