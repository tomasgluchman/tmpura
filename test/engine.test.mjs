// Engine.run, as the dashboard calls it: the path identity check between scan and run, and items that
// are in use at the scan or become in use during the run.

import assert from 'node:assert/strict';
import {appendFileSync, existsSync, readFileSync, renameSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {makeCase, outcomes, reportPair} from './support/case.mjs';

for (const dryRun of [true, false]) {
	test(`identity between scan and run: ${dryRun ? 'dry' : 'real'} run`, async t => {
		const c = makeCase(t);
		c.task('id');
		const [replaced, removed, grown, neighbour] = ['replaced', 'removed', 'grown', 'neighbour'].map(n => c.input('id', n));
		const e = c.engine({dryRun, origin: {via: 'dashboard'}});
		const scanned = await e.event('scanned');
		assert.deepEqual(scanned.items.map(i => i.id).sort(), [grown, neighbour, removed, replaced]);

		// The originals stay alive under another name, so a reused inode cannot decide the result.
		renameSync(replaced, join(c.kept, 'replaced'));
		writeFileSync(replaced, 'replacement');
		renameSync(removed, join(c.kept, 'removed'));
		appendFileSync(grown, 'grown');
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
			assert.ok(existsSync(grown));
		} else {
			assert.deepEqual(c.calls('id'), [grown]);
			assert.ok(existsSync(join(c.moved('id'), 'grown')));
		}
		assert.equal(readFileSync(replaced, 'utf8'), 'replacement');
		assert.ok(readFileSync(neighbour, 'utf8').startsWith('neighbour'));
		assert.ok(readFileSync(join(c.kept, 'replaced'), 'utf8').startsWith('replaced'));

		const report = reportPair(done.report);
		assert.deepEqual(report.startedBy, {via: 'dashboard'});
		assert.equal(report.dryRun, dryRun);
	});
}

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
	e.send({select: [opened, sibling]});
	const done = await e.event('done');
	assert.deepEqual(outcomes(done.items), {[opened]: ['skipped', 'in use by Holder'], [sibling]: ['ok', null]});
	assert.deepEqual(c.calls('use'), [sibling]);
	assert.ok(existsSync(opened));
	reportPair(done.report);
});
