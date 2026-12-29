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

test('a snapshot older than the run: the report tells how much is not free yet, with the snapshot as a possible cause', async t => {
	const c = makeCase(t);
	const old = new Date(Date.now() - 3600 * 1000);
	const pad = n => String(n).padStart(2, '0');
	const name = `com.apple.TimeMachine.${old.getFullYear()}-${pad(old.getMonth() + 1)}-${pad(old.getDate())}-${pad(old.getHours())}${pad(old.getMinutes())}00.local`;
	c.stub('tmutil', `[ "$1" = listlocalsnapshots ] && echo ${name}`);
	// Claims 100 GB: the fixture moves it within the disk, so no space comes free. That much, so that nothing
	// else this machine writes or deletes meanwhile matters.
	c.task('big', {scan: 'printf "item\\t104857600\\tyes\\t%s\\t\\n" "$IN/big"'});
	const big = c.input('big', 'big');
	const e = c.engine({dryRun: false, origin: {via: 'dashboard'}});
	await e.event('scanned');
	e.send({select: [big]});
	const done = await e.event('done');
	const report = reportPair(done.report);
	const txt = readFileSync(done.report, 'utf8');

	// The fixture moves the file within the disk, as a move to the Trash does: the snapshot is a possible
	// cause, not the measured one.
	assert.equal(report.summary.free.notFreeKb, 104857600 - report.summary.free.freedKb);
	assert.equal('heldKb' in report.summary.free, false);
	assert.match(report.lowFreed[0], /^Time Machine has 1 local snapshot taken before the run .*: they can keep a copy of deleted files/);
	assert.match(report.lowFreed.at(-1), /^Items moved to the Trash take their space until it is emptied/);
	assert.match(txt, /^Cleaned: +1 items, ~100\.0 GB \(~100\.0 GB of it caches that fill up again with use\)$/m);
	assert.match(txt, /^Free space: +[\d.]+ [kMG]B before, [\d.]+ [kMG]B after \([+−][\d.]+ [kMG]B\)$/m);
	assert.match(txt, /^Not free yet: ~[\d.]+ GB, cause not measured \(possible causes below\)$/m);
	assert.doesNotMatch(txt, /held by/);
	assert.doesNotMatch(txt, /24 h/);
	const ok = report.log.find(l => l.includes('✓'));
	assert.match(ok, /✓ .*big \(100\.0 GB\)$/, 'no free-space change per item');
});

test('no snapshot: the gap is still reported, with the Trash among the possible causes', async t => {
	const c = makeCase(t);
	c.stub('tmutil', 'exit 0'); // no local snapshots (this Mac may have real ones)
	c.task('big', {scan: 'printf "item\\t104857600\\tyes\\t%s\\t\\n" "$IN/big"'});
	const big = c.input('big', 'big');
	const e = c.engine({dryRun: false, origin: {via: 'dashboard'}});
	await e.event('scanned');
	e.send({select: [big]});
	const report = reportPair((await e.event('done')).report);
	assert.equal(report.summary.free.notFreeKb, 104857600 - report.summary.free.freedKb);
	assert.equal(report.lowFreed.some(l => /Time Machine/.test(l)), false);
	assert.match(report.lowFreed.at(-1), /^Items moved to the Trash/);
});
