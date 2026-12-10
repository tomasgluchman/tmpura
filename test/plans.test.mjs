// tmpura clean: plans from a selection (file and stdin), replaying a plan in a fresh process after the
// files changed (the identity check in plan.select, next to the one in Engine.run), and refusals.

import assert from 'node:assert/strict';
import {appendFileSync, existsSync, readFileSync, renameSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {makeCase, outcomes, reportPair} from './support/case.mjs';

const json = r => JSON.parse(r.stdout);
const planItems = (c, id) => JSON.parse(readFileSync(join(c.reports, `tmpura-${id}.plan.json`), 'utf8')).items.map(i => [i.task, i.id]).sort();

test('a plan holds exactly the accepted items and replays only what is unchanged', async t => {
	const c = makeCase(t);
	const token = c.token();
	c.task('p', {blockedBy: token, blockedName: 'Holder'});
	const [replaced, removed, opened, grown, busy, neighbour] = ['replaced', 'removed', 'opened', 'grown', 'busy', 'neighbour'].map(n => c.input('p', n));
	const ghost = join(c.inputs('p'), 'ghost');
	const busyHolder = await c.hold(busy, token);
	const selection = JSON.stringify([replaced, removed, opened, grown, busy, ghost].map(id => ({task: 'p', id})));
	const accepted = [replaced, removed, opened, grown].map(id => ['p', id]).sort();
	writeFileSync(join(c.dir, 'selection.json'), selection);

	const fromFile = await c.tmpura(['clean', '--select', join(c.dir, 'selection.json'), '--dry-run', '--json']);
	assert.equal(fromFile.code, 0, fromFile.stderr); // an unknown item of a healthy task is skipped, not a failure
	const plan = json(fromFile);
	assert.equal(plan.plan.created.id, plan.id);
	assert.deepEqual(planItems(c, plan.id), accepted);
	assert.deepEqual(outcomes(plan.items)[busy], ['skipped', 'in use by Holder']);
	assert.deepEqual(outcomes(plan.items)[ghost], ['skipped', 'not found by the scan']);

	const fromStdin = await c.tmpura(['clean', '--select', '-', '--dry-run', '--json'], {input: selection});
	assert.equal(fromStdin.code, 0, fromStdin.stderr);
	assert.equal(json(fromStdin).plan.created.id, json(fromStdin).id);
	assert.notEqual(json(fromStdin).id, plan.id);
	assert.deepEqual(planItems(c, json(fromStdin).id), accepted);
	assert.ok(!c.modes('p').includes('run'), 'dry runs do not start the task');

	busyHolder.kill();
	renameSync(replaced, join(c.kept, 'replaced'));
	writeFileSync(replaced, 'replacement');
	renameSync(removed, join(c.kept, 'removed'));
	await c.hold(opened, token);
	appendFileSync(grown, 'grown');

	const replay = await c.tmpura(['clean', '--plan', plan.id, '--json']);
	assert.equal(replay.code, 0, replay.stderr);
	const report = json(replay);
	assert.equal(report.plan.executed, plan.id);
	assert.deepEqual(outcomes(report.items), {
		[replaced]: ['skipped', 'changed since plan: another file or folder is in its place'],
		[removed]: ['skipped', 'changed since plan: no longer found by the scan'],
		[opened]: ['skipped', 'in use by Holder'],
		[grown]: ['ok', null],
	});
	assert.deepEqual(c.calls('p'), [grown]);
	assert.ok(existsSync(join(c.moved('p'), 'grown')));
	for (const f of [opened, busy, neighbour]) assert.ok(readFileSync(f, 'utf8').startsWith(f.split('/').at(-1)), f);
	assert.equal(readFileSync(replaced, 'utf8'), 'replacement');
	reportPair(join(c.reports, `tmpura-${report.id}.txt`));
});

test('clean refuses wrong usage (exit 2) and bad plans (exit 3) before any task runs', async t => {
	const c = makeCase(t);
	c.task('p');
	const item = c.input('p', 'item');
	const selection = JSON.stringify([{task: 'p', id: item}]);
	const made = await c.tmpura(['clean', '--select', '-', '--dry-run', '--json'], {input: selection});
	assert.equal(made.code, 0, made.stderr);
	const id = json(made).id;
	const plan = join(c.reports, `tmpura-${id}.plan.json`);
	const before = c.modes('p').length;

	const refused = async (args, code, message, input = '') => {
		const r = await c.tmpura(args, {input});
		assert.equal(r.code, code, `${args.join(' ')}: ${r.stderr}`);
		assert.match(r.stderr, message);
		assert.equal(c.modes('p').length, before, `${args.join(' ')} started a task`);
	};
	await refused(['clean', '--select', '-', '--json'], 2, /a real run needs a plan/, selection);
	await refused(['clean', '--select', '-', '--dry-run'], 2, /the selection must be a JSON array/, '{"task": "p"}');
	await refused(['clean', '--select', '-', '--dry-run'], 2, /JSON/, 'not json');
	await refused(['clean', '--plan', 'latest'], 3, /not a plan id: latest/);
	await refused(['clean', '--plan', '20260101-000000'], 3, /unknown plan 20260101-000000/);
	writeFileSync(join(c.reports, 'tmpura-20260101-000001.plan.json'), '{');
	await refused(['clean', '--plan', '20260101-000001'], 3, /plan 20260101-000001 cannot be read/);
	writeFileSync(join(c.reports, 'tmpura-20260101-000002.plan.json'), JSON.stringify({created: new Date().toISOString(), items: 'all'}));
	await refused(['clean', '--plan', '20260101-000002'], 3, /plan 20260101-000002 is not valid/);
	const old = JSON.parse(readFileSync(plan, 'utf8'));
	writeFileSync(plan, JSON.stringify({...old, created: new Date(Date.now() - 72 * 3600 * 1000).toISOString()}));
	await refused(['clean', '--plan', id], 3, new RegExp(`plan ${id} has expired`));
	assert.ok(existsSync(item));
});

test('an unknown task in a selection is reported and fails the run (exit 1)', async t => {
	const c = makeCase(t);
	c.task('p');
	const r = await c.tmpura(['clean', '--select', '-', '--dry-run', '--json'], {input: JSON.stringify([{task: 'nope', id: '/nope'}])});
	assert.equal(r.code, 1, r.stderr);
	assert.deepEqual(outcomes(json(r).items), {'/nope': ['skipped', 'no such task: nope']});
});
