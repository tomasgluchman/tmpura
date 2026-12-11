// Time Machine local snapshots keep deleted files on the disk. The run says so before it cleans, thins them
// last when the user selected that, and the report tells what was cleaned apart from what is free yet.

import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {makeCase, reportPair} from './support/case.mjs';

const THIN = 'tm_snapshots';
const thinTask = c => c.task(THIN, {title: 'A thin snapshots', recommended: false, scan: 'item_cmd', runItem: false, runCmd: 'echo thinned'});
const hint = /Time Machine local snapshots keep a copy of what this run cleans/;

test('snapshots found: the run says so before it cleans, unless thinning is selected; thinning runs last', async t => {
	const c = makeCase(t);
	thinTask(c);
	c.task('z', {title: 'Z files'});
	const file = c.input('z', 'file');

	const without = c.engine({dryRun: true, origin: {via: 'dashboard'}});
	await without.event('scanned');
	without.send({select: [file]});
	const report = reportPair((await without.event('done')).report);
	assert.match(report.log[1], hint, 'right after the run starts');

	const both = c.engine({dryRun: true, origin: {via: 'dashboard'}});
	await both.event('scanned');
	both.send({select: [file, '@']});
	const log = reportPair((await both.event('done')).report).log;
	assert.equal(log.some(l => hint.test(l)), false);
	assert.deepEqual(log.filter(l => l.startsWith('→')).map(l => l.split(' (')[0]), ['→ Z files', '→ A thin snapshots']);
});

test('no snapshots: no hint', async t => {
	const c = makeCase(t);
	c.task('z');
	const file = c.input('z', 'file');
	const e = c.engine({dryRun: true, origin: {via: 'dashboard'}});
	await e.event('scanned');
	e.send({select: [file]});
	const report = reportPair((await e.event('done')).report);
	assert.equal(report.log.some(l => hint.test(l)), false);
});

test('a snapshot older than the run: the report tells how much is not free yet and why', async t => {
	const c = makeCase(t);
	const old = new Date(Date.now() - 3600 * 1000);
	const pad = n => String(n).padStart(2, '0');
	const name = `com.apple.TimeMachine.${old.getFullYear()}-${pad(old.getMonth() + 1)}-${pad(old.getDate())}-${pad(old.getHours())}${pad(old.getMinutes())}00.local`;
	c.stub('tmutil', `[ "$1" = listlocalsnapshots ] && echo ${name}`);
	// Claims 80 MB: the fixture moves it within the disk, so no space comes free.
	c.task('big', {scan: 'printf "item\\t81920\\tyes\\t%s\\t\\n" "$IN/big"'});
	const big = c.input('big', 'big');
	const e = c.engine({dryRun: false, origin: {via: 'dashboard'}});
	await e.event('scanned');
	e.send({select: [big]});
	const done = await e.event('done');
	const report = reportPair(done.report);
	const txt = readFileSync(done.report, 'utf8');

	assert.ok(report.summary.free.heldKb > 70000, `heldKb ${report.summary.free.heldKb}`);
	assert.match(report.lowFreed[0], /^Time Machine keeps 1 local snapshot .* so ~\d+ MB is not free yet: it comes back as macOS removes them, usually within a day\./);
	assert.match(txt, /^Cleaned: +1 items, ~80 MB$/m);
	assert.match(txt, /^Free space: +[\d.]+ [kMG]B before, [\d.]+ [kMG]B after \([+−][\d.]+ [kMG]B\)$/m);
	assert.match(txt, /^Not yet free: ~\d+ MB, held by Time Machine local snapshots \(see below\)$/m);
	assert.doesNotMatch(txt, /24 h/);
	const ok = report.log.find(l => l.includes('✓'));
	assert.match(ok, /✓ .*big \(80 MB\)$/, 'no free-space change per item');
});
