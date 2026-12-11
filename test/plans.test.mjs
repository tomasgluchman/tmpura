// tmpura clean: plans from a selection (file and stdin), replaying a plan in a fresh process after the
// files changed (the identity check in plan.select, next to the one in Engine.run), and refusals.

import assert from 'node:assert/strict';
import {appendFileSync, existsSync, readdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {makeCase, outcomes, reportPair} from './support/case.mjs';

const json = r => JSON.parse(r.stdout);
/** The {task, id} pairs of a stored plan; its own id must be the one in its file name. */
const planItems = (c, id) => {
	const plan = JSON.parse(readFileSync(join(c.reports, `tmpura-${id}.plan.json`), 'utf8'));
	assert.equal(plan.id, id);
	return plan.items.map(i => [i.task, i.id]).sort();
};

test('a plan holds exactly the accepted items and replays only what is unchanged', async t => {
	const c = makeCase(t);
	const token = c.token();
	c.task('p', {blockedBy: token, blockedName: 'Holder'});
	const [replaced, removed, opened, grown, busy, neighbour] = ['replaced', 'removed', 'opened', 'grown', 'busy', 'neighbour'].map(n => c.input('p', n));
	const ghost = join(c.inputs('p'), 'ghost');
	const busyHolder = await c.hold(busy, token);
	const before = c.snapshot([opened, busy, neighbour]);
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
	assert.deepEqual(c.movedFiles('p'), ['grown']);
	assert.equal(existsSync(grown), false);
	assert.deepEqual(c.contents([opened, busy, neighbour]), before);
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
	await refused(['clean', '--select', '-', '--dry-run'], 2, /the selection must be a JSON array/, JSON.stringify([{task: 'p', id: item}, {task: 'p', id: 5}]));
	await refused(['clean', '--plan', 'latest'], 3, /not a plan id: latest/);
	await refused(['clean', '--plan', '20260101-000000'], 3, /unknown plan 20260101-000000/);
	writeFileSync(join(c.reports, 'tmpura-20260101-000001.plan.json'), '{');
	await refused(['clean', '--plan', '20260101-000001'], 3, /plan 20260101-000001 cannot be read/);
	writeFileSync(join(c.reports, 'tmpura-20260101-000002.plan.json'), JSON.stringify({created: new Date().toISOString(), items: 'all'}));
	await refused(['clean', '--plan', '20260101-000002'], 3, /plan 20260101-000002 is not valid/);
	writeFileSync(join(c.reports, 'tmpura-20260101-000003.plan.json'), JSON.stringify({created: new Date().toISOString(), items: [{task: 'p', id: item}, {task: 'p'}]}));
	await refused(['clean', '--plan', '20260101-000003'], 3, /plan 20260101-000003 is not valid/);
	const old = JSON.parse(readFileSync(plan, 'utf8'));
	writeFileSync(plan, JSON.stringify({...old, created: new Date(Date.now() - 72 * 3600 * 1000).toISOString()}));
	await refused(['clean', '--plan', id], 3, new RegExp(`plan ${id} has expired`));
	assert.ok(existsSync(item));
});

test('a selection naming an unknown task is refused (exit 2) with no report and no plan', async t => {
	const c = makeCase(t);
	c.task('p');
	const item = c.input('p', 'item');
	const r = await c.tmpura(['clean', '--select', '-', '--dry-run', '--json'], {input: JSON.stringify([{task: 'p', id: item}, {task: 'nope', id: '/nope'}, {task: 'gone', id: '/x'}])});
	assert.equal(r.code, 2, r.stderr);
	assert.match(r.stderr, /no such task: nope, gone/);
	assert.equal(r.stdout, '');
	assert.ok(!existsSync(c.reports) || readdirSync(c.reports).length === 0, 'no report, no plan');
	assert.ok(!c.modes('p').includes('scan'), 'refused before the scan');
});

test('a plan whose task was removed since the dry run skips its items with "no such task"', async t => {
	const c = makeCase(t);
	c.task('p');
	const item = c.input('p', 'item');
	const dry = await c.tmpura(['clean', '--select', '-', '--dry-run', '--json'], {input: JSON.stringify([{task: 'p', id: item}])});
	renameSync(join(c.pkg, 'tasks/p.sh'), join(c.kept, 'p.sh'));
	const r = await c.tmpura(['clean', '--plan', json(dry).id, '--json']);
	assert.equal(r.code, 1, r.stderr);
	assert.deepEqual(outcomes(json(r).items), {[item]: ['skipped', 'no such task: p']});
	assert.ok(existsSync(item));
});

test('a plan item belongs to its task: another task listing the same path is not cleaned', async t => {
	const c = makeCase(t);
	c.task('q');
	const shared = c.input('q', 'shared');
	c.task('p', {scan: `printf '%s\\0' ${JSON.stringify(shared)} | sized`}); // lists q's file too
	const dry = await c.tmpura(['clean', '--select', '-', '--dry-run', '--json'], {input: JSON.stringify([{task: 'q', id: shared}])});
	assert.equal(dry.code, 0, dry.stderr);
	const plan = json(dry);
	assert.deepEqual(planItems(c, plan.id), [['q', shared]]);
	const real = await c.tmpura(['clean', '--plan', plan.id, '--json']);
	assert.equal(real.code, 0, real.stderr);
	assert.deepEqual(json(real).items.map(i => [i.task, i.id, i.status]), [['q', shared, 'ok']]);
	assert.deepEqual(c.calls('q'), [shared]);
	assert.deepEqual(c.calls('p'), []);
	assert.ok(c.modes('p').includes('meta') && !c.modes('p').includes('scan'), 'a task not in the plan is not even scanned');
});

test('a selection of only unknown items of a healthy task is not a failure (exit 0) and writes no plan', async t => {
	const c = makeCase(t);
	c.task('p');
	const ghost = join(c.inputs('p'), 'ghost');
	const r = await c.tmpura(['clean', '--select', '-', '--dry-run', '--json'], {input: JSON.stringify([{task: 'p', id: ghost}])});
	assert.equal(r.code, 0, r.stderr);
	const report = json(r);
	assert.deepEqual(outcomes(report.items), {[ghost]: ['skipped', 'not found by the scan']});
	assert.equal(report.plan.created, null, 'nothing to clean: no plan');
	assert.ok(!existsSync(join(c.reports, `tmpura-${report.id}.plan.json`)));
	assert.match(r.stderr, /no plan: no item can be cleaned/);
	assert.match(readFileSync(join(c.reports, `tmpura-${report.id}.txt`), 'utf8'), /^Plan: +none: no item can be cleaned$/m);
});

test('a plan is refused (exit 3) when its task changed or an own task replaced it since the dry run', async t => {
	const c = makeCase(t);
	c.task('p');
	const item = c.input('p', 'item');
	const before = c.snapshot([item]);
	const dryRun = async () => {
		const r = await c.tmpura(['clean', '--select', '-', '--dry-run', '--json'], {input: JSON.stringify([{task: 'p', id: item}])});
		assert.equal(r.code, 0, r.stderr);
		return json(r).id;
	};

	const edited = await dryRun();
	c.task('p', {title: 'Fixture p, edited'});
	const r1 = await c.tmpura(['clean', '--plan', edited, '--json']);
	assert.equal(r1.code, 3, r1.stderr);
	assert.match(r1.stderr, /task p changed since plan .*Make a new plan with a dry run/);

	const replaced = await dryRun();
	c.task('p', {user: true}); // an own task with the same id replaces the built-in one
	const r2 = await c.tmpura(['clean', '--plan', replaced, '--json']);
	assert.equal(r2.code, 3, r2.stderr);
	assert.match(r2.stderr, /task p changed since plan .*\.config\/tmpura\/tasks\/p\.sh/);

	assert.deepEqual(c.calls('p'), []);
	assert.deepEqual(c.contents([item]), before);
	const fresh = await c.tmpura(['clean', '--plan', await dryRun(), '--json']);
	assert.equal(fresh.code, 0, fresh.stderr);
	assert.deepEqual(c.calls('p'), [item]);
});

test('a plan without task hashes or from another tmpura version is refused (exit 3)', async t => {
	const c = makeCase(t);
	c.task('p');
	const item = c.input('p', 'item');
	const r = await c.tmpura(['clean', '--select', '-', '--dry-run', '--json'], {input: JSON.stringify([{task: 'p', id: item}])});
	const id = json(r).id;
	const file = join(c.reports, `tmpura-${id}.plan.json`);
	const plan = JSON.parse(readFileSync(file, 'utf8'));
	for (const [old, message] of [[{...plan, tasks: undefined}, /does not record the code of task p/], [{...plan, tmpura: '0.0.1'}, /was made by tmpura 0\.0\.1/]]) {
		writeFileSync(file, JSON.stringify(old));
		const run = await c.tmpura(['clean', '--plan', id]);
		assert.equal(run.code, 3, run.stderr);
		assert.match(run.stderr, message);
	}
	assert.deepEqual(c.calls('p'), []);
});

test('a large selection on stdin is read whole', async t => {
	const c = makeCase(t);
	c.task('p');
	const item = c.input('p', 'item');
	// Over 64 kB, more than a pipe holds at once.
	const selection = [{task: 'p', id: item}, ...Array.from({length: 2000}, (_, i) => ({task: 'p', id: join(c.inputs('p'), `ghost-${i}`)}))];
	const r = await c.tmpura(['clean', '--select', '-', '--dry-run', '--json'], {input: JSON.stringify(selection)});
	assert.equal(r.code, 0, r.stderr);
	assert.deepEqual(planItems(c, json(r).id), [['p', item]]);
});
