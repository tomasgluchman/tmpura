// Engine.run, as the dashboard calls it: the path identity check between scan and run and during the run,
// and items that are in use at the scan or become in use during the run.

import assert from 'node:assert/strict';
import {appendFileSync, existsSync, readFileSync, renameSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {makeCase, outcomes, reportPair, until} from './support/case.mjs';

/** Replaces a file with another one; the original stays alive in kept/, so a reused inode cannot decide the result. */
const replace = (c, file) => {
	renameSync(file, join(c.kept, file.split('/').at(-1)));
	writeFileSync(file, 'replacement');
};

for (const dryRun of [true, false]) {
	test(`identity between scan and run: ${dryRun ? 'dry' : 'real'} run`, async t => {
		const c = makeCase(t);
		c.task('id');
		const [replaced, removed, grown, neighbour] = ['replaced', 'removed', 'grown', 'neighbour'].map(n => c.input('id', n));
		const e = c.engine({dryRun, origin: {via: 'dashboard'}});
		const scanned = await e.event('scanned');
		assert.deepEqual(scanned.items.map(i => i.id).sort(), [grown, neighbour, removed, replaced]);

		replace(c, replaced);
		renameSync(removed, join(c.kept, 'removed'));
		appendFileSync(grown, 'grown');
		const before = c.snapshot([replaced, grown, neighbour, join(c.kept, 'replaced'), join(c.kept, 'removed')]);
		e.send({select: [replaced, removed, grown]});
		const done = await e.event('done');

		assert.deepEqual(outcomes(done.items), {
			[replaced]: ['skipped', 'changed since scan: another file or folder is in its place'],
			[removed]: ['skipped', 'changed since scan: it is gone'],
			[grown]: ['ok', null],
			[neighbour]: ['pending', null],
		});
		if (dryRun) {
			assert.deepEqual(c.modes('id'), ['meta', 'scan'], 'a dry run does not start the task');
			assert.deepEqual(c.calls('id'), []);
			assert.deepEqual(c.contents(Object.keys(before)), before);
		} else {
			assert.deepEqual(c.calls('id'), [grown]);
			assert.deepEqual(c.movedFiles('id'), ['grown']);
			assert.equal(existsSync(grown), false);
			assert.equal(readFileSync(join(c.moved('id'), 'grown'), 'utf8'), before[grown]);
			const {[grown]: _, ...rest} = before;
			assert.deepEqual(c.contents(Object.keys(rest)), rest);
		}

		const report = reportPair(done.report);
		assert.deepEqual(report.startedBy, {via: 'dashboard'});
		assert.equal(report.dryRun, dryRun);
	});
}

test('identity during the run: an item replaced or removed while an earlier one runs is skipped', async t => {
	const c = makeCase(t);
	c.task('id');
	// Sizes set the run order: slow-first, then replaced, removed.
	const [first, replaced, removed] = [['slow-first', 16], ['replaced', 8], ['removed', 4]].map(([n, kb]) => c.input('id', n, kb));
	const e = c.engine({dryRun: false, origin: {via: 'dashboard'}});
	await e.event('scanned');
	e.send({select: [first, replaced, removed]});
	await until(() => c.started('slow-first'));
	replace(c, replaced);
	renameSync(removed, join(c.kept, 'removed'));
	c.release('slow-first');
	const done = await e.event('done');
	assert.deepEqual(outcomes(done.items), {
		[first]: ['ok', null],
		[replaced]: ['skipped', 'changed since scan: another file or folder is in its place'],
		[removed]: ['skipped', 'changed since scan: it is gone'],
	});
	assert.deepEqual(c.calls('id'), [first]);
	assert.equal(readFileSync(replaced, 'utf8'), 'replacement');
	assert.ok(existsSync(join(c.kept, 'removed')));
});

test('in use: detected at the scan', async t => {
	const c = makeCase(t);
	const token = c.token();
	c.task('use', {blockedBy: token, blockedName: 'Holder'});
	const opened = c.input('use', 'opened');
	const free = c.input('use', 'free');
	await c.hold(opened, token);
	const r = await c.tmpura(['scan', '--json']);
	assert.equal(r.code, 0, r.stderr);
	const items = JSON.parse(r.stdout).tasks[0].items;
	assert.deepEqual(Object.fromEntries(items.map(i => [i.id, i.inUse])), {[opened]: 'Holder', [free]: null});
});

test('in use: an item opened after the scan is skipped by the run', async t => {
	const c = makeCase(t);
	const token = c.token();
	c.task('use', {blockedBy: token, blockedName: 'Holder'});
	const opened = c.input('use', 'opened');
	const sibling = c.input('use', 'sibling'); // the control: never opened
	const e = c.engine({dryRun: false, origin: {via: 'dashboard'}});
	const scanned = await e.event('scanned');
	assert.deepEqual(scanned.items.map(i => i.inUse), ['', ''], 'free at the scan');

	await c.hold(opened, token);
	const before = c.snapshot([opened]);
	e.send({select: [opened, sibling]});
	const done = await e.event('done');
	assert.deepEqual(outcomes(done.items), {[opened]: ['skipped', 'in use by Holder'], [sibling]: ['ok', null]});
	assert.deepEqual(c.calls('use'), [sibling]);
	assert.deepEqual(c.contents([opened]), before);
	reportPair(done.report);
});

test('in use: an item opened while an earlier one runs is skipped', async t => {
	const c = makeCase(t);
	const token = c.token();
	c.task('use', {blockedBy: token, blockedName: 'Holder'});
	const [first, opened, sibling] = [['slow-first', 16], ['opened', 8], ['sibling', 4]].map(([n, kb]) => c.input('use', n, kb));
	const e = c.engine({dryRun: false, origin: {via: 'dashboard'}});
	await e.event('scanned');
	e.send({select: [first, opened, sibling]});
	await until(() => c.started('slow-first'));
	await c.hold(opened, token);
	c.release('slow-first');
	const done = await e.event('done');
	assert.deepEqual(outcomes(done.items), {
		[first]: ['ok', null],
		[opened]: ['skipped', 'in use by Holder'],
		[sibling]: ['ok', null],
	});
	assert.deepEqual(c.calls('use'), [first, sibling]);
	assert.ok(existsSync(opened));
});
