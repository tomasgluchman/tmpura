// Items cut off during a run: by the task's time limit, or by a second Ctrl+C. The started item is
// interrupted, an item never fed to the script is not, and no fixture process is left.

import assert from 'node:assert/strict';
import {test} from 'node:test';
import {makeCase, outcomes, reportPair, reportPath, until} from './support/case.mjs';

// The deadline allows the task's limit plus the engine's kill grace (5 s).
const DEADLINE = {timeout: 30000};

test('a task that exceeds its time limit marks the started item interrupted', DEADLINE, async t => {
	const c = makeCase(t);
	c.task('t', {timeout: 2});
	const slow = c.input('t', 'slow', 16); // runs first (largest) and hangs
	const later = c.input('t', 'later', 4);
	const r = await c.tmpura(['--headless', '--level', 'all']);
	assert.equal(r.code, 1, r.stdout);
	assert.ok(c.started('slow'));
	const report = reportPair(reportPath(r.stdout));
	assert.deepEqual(outcomes(report.items), {
		[slow]: ['interrupted', 'the task exceeded 2 s during this item; it may be partly cleaned'],
		[later]: ['failed', 'not run'],
	});
	assert.deepEqual(report.startedBy, {via: 'headless', terminal: false, level: 'all'});
	assert.deepEqual(c.calls('t'), [slow]);
	assert.ok(await c.noFixtureProcesses(), 'a fixture process is left');
});

test('a second signal ends the current item at once, writes the report and exits 130', DEADLINE, async t => {
	const c = makeCase(t);
	c.task('t');
	const slow = c.input('t', 'slow', 16);
	const later = c.input('t', 'later', 4);
	const run = c.start(`${c.pkg}/src/main.tsx`, ['--headless', '--level', 'all']);
	await until(() => c.started('slow'));
	run.child.kill('SIGINT');
	await run.waitFor(/== interrupted: stopping after the current item/);
	run.child.kill('SIGINT');
	const r = await run.done;
	assert.equal(r.code, 130, r.stdout);
	const report = reportPair(reportPath(r.stdout));
	assert.deepEqual(outcomes(report.items), {
		[slow]: ['interrupted', 'the task script ended during this item; it may be partly cleaned'],
		[later]: ['skipped', 'stopped by the user'],
	});
	assert.equal(report.summary.stoppedByUser, true);
	assert.deepEqual(c.calls('t'), [slow]);
	assert.ok(await c.noFixtureProcesses(), 'a fixture process is left');
});
