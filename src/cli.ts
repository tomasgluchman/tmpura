// Subcommands for scripts and agents: scan, analyze, clean, reports, report, log, tasks, task test. Results go to stdout,
// as JSON with --json (formats: JSON.md); progress goes to stderr. Exit codes: 0 ok, 1 a scan or an item
// failed or was interrupted (or the report or log is missing; task test: the task has problems), 2 wrong usage,
// 3 the plan is refused, 130 the run was cut short by a second signal.

import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {hostname} from 'node:os';
import {join} from 'node:path';
import {ACCESS_HELP, blockLines, Engine, findingsJson, humanKb, refillKb, sumKb, isOption, type Item, type Level, LOG_DIR, PATHS, REPORT_DIR, SCHEMA, SECTIONS, systemInfo, type Task, VERSION} from './engine.ts';
import {stopOnSignal} from './headless.ts';
import {ID, loadPlan, type Plan, planChanged, readSelection, select, type Wanted} from './plan.ts';
import {restartBlock} from './restart.ts';
import {listTasks, testTask} from './tasks.ts';
import {cachedUpdate} from './update.ts';

export interface Options {
	json: boolean;
	dryRun: boolean;
	plan?: string;
	select?: string;
	last: boolean;
	date?: string;
}

export class UsageError extends Error {}

// main exits right after the command: wait until stdout took everything, or a pipe gets cut off.
const write = (text: string) => new Promise(done => process.stdout.write(text, done));
const print = (data: object) => write(`${JSON.stringify(data, null, 2)}\n`);
const fail = (message: string, code = 1) => {
	console.error(`tmpura: ${message}`);
	return code;
};
const header = (kind: string) => ({schema: SCHEMA, kind, tmpura: VERSION, host: hostname()});

export async function cli(command: string, args: string[], o: Options): Promise<number> {
	const allowed: Record<string, (keyof Options)[]> = {
		scan: ['json'],
		analyze: ['json'],
		clean: ['json', 'dryRun', 'plan', 'select'],
		reports: ['json'],
		report: ['json', 'last'],
		log: ['json', 'date'],
		tasks: ['json'],
		task: ['json'],
	};
	const used = (Object.keys(o) as (keyof Options)[]).filter(k => o[k]);
	const bad = used.find(k => !allowed[command].includes(k));
	if (bad) throw new UsageError(`${command} does not take --${bad === 'dryRun' ? 'dry-run' : bad}`);
	if (command === 'task') {
		if (args[0] !== 'test' || args.length !== 2) throw new UsageError('usage: tmpura task test <file> [--json]');
		return taskTest(args[1], o.json);
	}
	if (args.length > (command === 'report' ? 1 : 0)) throw new UsageError(`too many arguments for ${command}`);
	if (command === 'scan') return scan(o.json);
	if (command === 'analyze') return analyze(o.json);
	if (command === 'clean') return clean(o);
	if (command === 'reports') return reports(o.json);
	if (command === 'report') return report(args[0], o);
	if (command === 'tasks') return tasks(o.json);
	return log(o);
}

// ---------- scan, analyze ----------

const taskJson = (t: Task) => ({
	id: t.id,
	file: t.file,
	source: t.source,
	title: t.title,
	section: t.section,
	recommended: t.recommended,
	riskNote: t.riskNote,
	command: t.command,
	blockedBy: t.blockedBy,
	error: t.error ?? null,
	notes: t.notes,
	denied: t.denied,
	items: t.items.map(i => ({id: i.id, label: i.label, kb: i.kb, recommended: i.recommended, manual: i.manual, refills: i.refills, includes: i.includes?.id ?? null, detail: i.detail, inUse: i.inUse || null, option: isOption(i)})),
});

async function scan(json: boolean) {
	const engine = new Engine(() => {}, {onLog: line => console.error(line), dailyLog: false});
	await engine.load();
	await engine.scan();
	await engine.adviseRestart();
	// The same selection as Ctrl+R and Ctrl+A in the dashboard.
	const estimate = Object.fromEntries((['recommended', 'all'] as Level[]).map(level => {
		engine.select(level);
		const list = engine.selected();
		return [level, {items: list.length, kb: sumKb(list), refillsKb: refillKb(list), unknownSize: list.filter(i => i.kb === null).length}];
	}));
	if (json) await print({...header('scan'), system: systemInfo(), freeKb: engine.freeNow, tasks: engine.tasks.map(taskJson), estimate, restart: engine.restarts});
	else {
		const lines: string[] = [];
		let section = '';
		for (const t of engine.tasks) {
			if (t.section !== section) lines.push(`\n${SECTIONS[(section = t.section)]}`);
			const state = t.error ? `error: ${t.error}` : t.items.length ? `${t.items.length} item(s), ${humanKb(sumKb(t.items))}${t.items.some(i => i.inUse) ? ', some in use' : ''}` : t.denied.length ? 'no access' : 'nothing';
			lines.push(`  ${t.title} [${t.id}]${t.recommended ? ' (recommended)' : ''}: ${state}`);
		}
		const line = (l: string) => `${l}: ${estimate[l].items} item(s), ~${humanKb(estimate[l].kb)}${estimate[l].refillsKb ? ` (~${humanKb(estimate[l].refillsKb)} fills up again with use)` : ''}${estimate[l].unknownSize ? `, ${estimate[l].unknownSize} of unknown size` : ''}`;
		lines.push(`\nfree ${humanKb(engine.freeNow)} · ${line('recommended')} · ${line('all')}`);
		const restart = restartBlock(engine.restarts);
		if (engine.denied.length) lines.push('', `no access to: ${engine.denied.join(', ')}`, `  ${ACCESS_HELP}`);
		if (restart) lines.push('', ...blockLines([restart]));
		await write(`${lines.join('\n')}\n`);
	}
	return engine.tasks.some(t => t.error) ? 1 : 0;
}

async function analyze(json: boolean) {
	const engine = new Engine(() => {}, {dailyLog: false});
	console.error('== analysis ==');
	await engine.analyze();
	if (!json) {
		await write(`${blockLines(engine.findings).join('\n')}\n`);
		return engine.analysisError ? 1 : 0;
	}
	await print({...header('analysis'), findings: findingsJson(engine.findings)});
	return engine.analysisError ? 1 : 0;
}

// ---------- clean ----------

async function clean(o: Options) {
	if (!o.plan === !o.select) throw new UsageError('clean needs either --plan <id> or --select <file|-> --dry-run');
	if (o.select && !o.dryRun)
		throw new UsageError('a real run needs a plan: make one with --select <file|-> --dry-run, review it, then run clean --plan <id>');
	let plan: Plan | null = null;
	let wanted: Wanted[];
	try {
		plan = o.plan ? loadPlan(o.plan) : null;
		wanted = plan ? plan.items : await readSelection(o.select!);
	} catch (e) {
		return fail((e as Error).message, o.plan ? 3 : 2);
	}
	const out = (line: string) => (o.json ? console.error : console.log)(line);
	const engine = new Engine(() => {}, {dryRun: o.dryRun, onLog: out});
	const cutShort = stopOnSignal(engine);
	await engine.load(new Set(wanted.map(w => w.task))); // meta of the needed tasks only
	const changed = plan && planChanged(plan, engine.tasks);
	if (changed) return fail(changed, 3);
	// A new selection must name existing tasks (a plan's task may have gone since: select() skips its items).
	const unknown = plan ? [] : [...new Set(wanted.map(w => w.task))].filter(id => !engine.tasks.some(t => t.id === id));
	if (unknown.length) return fail(`no such task: ${unknown.join(', ')} (tmpura tasks lists them); nothing was planned`, 2);
	await engine.scan();
	engine.update = cachedUpdate();
	const skipped = select(engine, wanted, Boolean(o.plan));
	await engine.run({via: 'cli'}, skipped, o.plan ?? '');
	if (!engine.reportFile) return 1;
	if (o.json) await write(readFileSync(engine.reportFile.replace(/\.txt$/, '.json'), 'utf8'));
	if (cutShort()) return 130;
	return engine.tasks.some(t => t.error || t.items.some(i => i.status === 'err' || i.status === 'interrupted')) ? 1 : 0;
}

// ---------- reports, report, log ----------

const reportIds = () =>
	!existsSync(REPORT_DIR) ? [] : readdirSync(REPORT_DIR)
		.map(f => /^tmpura-(.+)\.txt$/.exec(f)?.[1])
		.filter((id): id is string => Boolean(id && ID.test(id)))
		.sort((a, b) => b.localeCompare(a, 'en', {numeric: true}));

const reportFile = (id: string, ext: string) => join(REPORT_DIR, `tmpura-${id}.${ext}`);

function readJson(file: string) {
	try {
		return JSON.parse(readFileSync(file, 'utf8'));
	} catch {
		return null; // older than 0.3.0 (text only), or unreadable
	}
}

async function reports(json: boolean) {
	const list = reportIds().map(id => {
		const r = readJson(reportFile(id, 'json'));
		const plan = reportFile(id, 'plan.json');
		return {
			id,
			txt: reportFile(id, 'txt'),
			json: r ? reportFile(id, 'json') : null,
			plan: existsSync(plan) ? plan : null,
			started: r?.started ?? null,
			startedBy: r?.startedBy ?? null,
			dryRun: r?.dryRun ?? null,
			scanOnly: r?.scanOnly ?? null,
			summary: r?.summary ?? null,
		};
	});
	if (json) await print({...header('reports'), dir: REPORT_DIR, reports: list});
	else for (const r of list) {
		const s = r.summary;
		await write(`${r.id}  ${r.scanOnly ? 'scan   ' : r.dryRun ? 'dry run' : r.dryRun === false ? 'cleanup' : '       '}  ${r.scanOnly ? `${s.items} items found, ~${humanKb(s.expectedKb)}` : s ? `${s.cleaned.items}/${s.items} items, ~${humanKb(s.cleaned.expectedKb)}${s.failed ? `, ${s.failed} failed` : ''}` : '(text only)'}${r.plan ? '  [plan]' : ''}\n`);
	}
	return 0;
}

async function report(id: string | undefined, o: Options) {
	if (id && o.last) throw new UsageError('give a report id or --last, not both');
	if (id && !ID.test(id)) throw new UsageError(`not a report id: ${id} (tmpura reports lists them)`);
	const target = id ?? reportIds()[0];
	if (!target) return fail(`no reports yet in ${REPORT_DIR}`);
	const file = reportFile(target, o.json ? 'json' : 'txt');
	if (!existsSync(file)) return fail(o.json && existsSync(reportFile(target, 'txt')) ? `report ${target} has no JSON version (made before tmpura 0.3.0)` : `no report ${target}`);
	await write(readFileSync(file, 'utf8'));
	return 0;
}

async function log(o: Options) {
	const date = o.date ?? new Date().toISOString().slice(0, 10);
	if (!/^\d{4}-\d\d-\d\d$/.test(date)) throw new UsageError(`--date takes YYYY-MM-DD, not ${date}`);
	const file = join(LOG_DIR, `${date}.log`);
	if (!existsSync(file)) return fail(`no log for ${date} (${file})`);
	const text = readFileSync(file, 'utf8');
	if (o.json) await print({...header('log'), date, file, lines: text.split('\n').filter(Boolean)});
	else await write(text);
	return 0;
}

// ---------- tasks, task test ----------

async function tasks(json: boolean) {
	const list = listTasks();
	if (json) {
		await print({...header('tasks'), dirs: {builtIn: PATHS.builtInTasks, user: PATHS.userTasks}, tasks: list});
		return 0;
	}
	const lines = list.map(t => `${t.source === 'user' ? 'own     ' : 'built-in'}  ${t.id.padEnd(24)} ${t.file}${t.overrides ? '  (replaces the built-in one)' : t.overriddenBy ? '  (replaced by your own)' : ''}`);
	await write(`${lines.join('\n')}\n`);
	return 0;
}

async function taskTest(file: string, json: boolean) {
	const t = await testTask(file);
	if (json) await print({...header('task-test'), ...t});
	else {
		const v = t.meta?.values ?? {};
		const kb = t.scan?.items.reduce((s, i) => s + (i.kb ?? 0) - (i.includes ? Math.min(i.kb ?? 0, t.scan!.items.find(m => m.id === i.includes)?.kb ?? 0) : 0), 0) ?? 0;
		const lines = [
			`task ${t.id}: ${t.file}`,
			`  syntax  ${t.syntax.ok ? 'ok' : 'failed'}`,
			...(t.meta ? [`  meta    ${t.meta.ok ? `"${v.title}", section ${v.section}, recommended ${v.recommended}` : 'failed'}`] : []),
			...(t.scan ? [`  scan    ${t.scan.error ? 'failed' : `${t.scan.items.length} item(s), ~${humanKb(kb)}`}${t.scan.notes.length ? `, ${t.scan.notes.length} note(s)` : ''}`] : []),
			...(t.scan?.items ?? []).map(i => `            ${humanKb(i.kb).padStart(8)}  ${i.label || (i.id === '@' && v.command) || i.id}${i.recommended ? '  (recommended)' : i.manual ? '  (careful: only by hand)' : ''}${i.inUse ? `  (in use by ${i.inUse})` : ''}${i.detail ? `\n                      ${i.detail}` : ''}`),
			...(t.scan?.restart ?? []).map(r => `            on restart: ${r.exact ? '' : '~'}${humanKb(r.kb)}  ${r.text}`),
			...(t.scan?.denied ?? []).map(p => `            no access: ${p}`),
			...(t.scan?.notes ?? []).map(n => `            note: ${n}`),
			...t.warnings.map(w => `  · ${w}`),
			...t.problems.map(p => `  ! ${p}`),
			t.ok ? 'ok (run was not called: try the task with tmpura --dry-run)' : `${t.problems.length} problem(s)`,
		];
		await write(`${lines.join('\n')}\n`);
	}
	return t.ok ? 0 : 1;
}
