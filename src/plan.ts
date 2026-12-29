// Plans: a dry run writes the items it would clean (engine.ts, writeReport); `tmpura clean --plan <id>`
// cleans exactly those, if they are still the same. Format: JSON.md.

import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {type Engine, type Item, PLAN_HOURS, REPORT_DIR, type Task, taskHash, VERSION} from './engine.ts';

export interface Wanted {
	task: string;
	id: string;
	inode?: string | null; // from a plan: the path's identity when the plan was made
	expectedKb?: number | null;
	includes?: string | null; // the item of the same task whose size this one's contains
	name?: string;
}

export interface Plan {
	id: string;
	created: string;
	tmpura?: string;
	tasks?: Record<string, {file: string; sha256: string}>; // since 0.5.0
	items: Wanted[];
}

/** A report or plan id: the run's start time, with -2, -3, … for runs started in the same second. */
export const ID = /^\d{8}-\d{6}(-\d+)?$/;

/** Reads a plan; an unknown, unreadable or expired one throws with a message for the user. */
export function loadPlan(id: string): Plan {
	const file = join(REPORT_DIR, `tmpura-${id}.plan.json`);
	if (!ID.test(id)) throw new Error(`not a plan id: ${id} (an id looks like 20261209-151101; tmpura reports lists them)`);
	if (!existsSync(file)) throw new Error(`unknown plan ${id}: there is no ${file}`);
	let plan: Plan;
	try {
		plan = JSON.parse(readFileSync(file, 'utf8'));
	} catch (e) {
		throw new Error(`plan ${id} cannot be read: ${(e as Error).message}`);
	}
	if (!Array.isArray(plan?.items) || !plan.items.every(w => typeof w?.task === 'string' && typeof w?.id === 'string'))
		throw new Error(`plan ${id} is not valid: "items" must be a list of {"task", "id", …}`);
	const age = Date.now() - Date.parse(plan.created);
	if (!(age < PLAN_HOURS * 3600 * 1000))
		throw new Error(`plan ${id} has expired: it was made ${plan.created}, and a plan is valid for ${PLAN_HOURS} hours. Make a new one with a dry run.`);
	return plan;
}

/**
 * Why a plan no longer says what would run: tmpura or the code of one of its tasks changed since the dry
 * run (an edited task, an own task replacing a built-in one). '' when nothing changed.
 */
export function planChanged(plan: Plan, tasks: Task[]): string {
	const again = 'Make a new plan with a dry run.';
	if (plan.tmpura !== VERSION) return `plan ${plan.id} was made by tmpura ${plan.tmpura ?? '(unknown version)'}, this is ${VERSION}. ${again}`;
	for (const id of new Set(plan.items.map(w => w.task))) {
		const was = plan.tasks?.[id];
		const now = tasks.find(t => t.id === id);
		if (!was) return `plan ${plan.id} does not record the code of task ${id}. ${again}`;
		if (now && (now.file !== was.file || taskHash(now.file) !== was.sha256)) return `task ${id} changed since plan ${plan.id} (now ${now.file}). ${again}`;
		// A task that is gone: select() skips its items with "no such task".
	}
	return '';
}

/** All of stdin. readFileSync(0) fails with EAGAIN on a pipe whose writer has not written everything yet. */
async function readStdin() {
	const chunks: Buffer[] = [];
	for await (const chunk of process.stdin) chunks.push(chunk);
	return Buffer.concat(chunks).toString('utf8');
}

/** Reads a selection, a JSON array of {task, id}, from a file or stdin ("-"). */
export async function readSelection(file: string): Promise<Wanted[]> {
	const list = JSON.parse(file === '-' ? await readStdin() : readFileSync(file, 'utf8'));
	if (!Array.isArray(list) || !list.every(w => typeof w?.task === 'string' && typeof w?.id === 'string'))
		throw new Error('the selection must be a JSON array of {"task": "<task id>", "id": "<item id>"}');
	return list.map(w => ({task: w.task, id: w.id}));
}

/**
 * After a scan: selects the wanted items and nothing else. Items that are missing, were replaced since the
 * plan (another inode) or are in use are not selected; they are returned with the reason, for the report.
 */
export function select(engine: Engine, wanted: Wanted[], fromPlan: boolean): Item[] {
	engine.select('none');
	const skipped: Item[] = [];
	// By task and item id: a search per wanted item would be quadratic for large selections.
	const tasks = new Map(engine.tasks.map(t => [t.id, t]));
	const items = new Map(engine.tasks.map(t => [t, new Map(t.items.map(i => [i.id, i]))]));
	for (const w of wanted) {
		let task = tasks.get(w.task);
		if (!task) {
			// No such task (anymore): a placeholder keeps the item in the report.
			task = {id: w.task, file: '', title: w.task, section: 'caches', riskNote: '', command: '', recommended: false, refills: 'no', blockedBy: '', blockedName: '', source: 'user', timeout: 0, state: 'error', error: 'no such task', notes: [], denied: [], restarts: [], items: []} satisfies Task;
			engine.tasks.push(task);
			tasks.set(task.id, task);
			items.set(task, new Map());
		}
		let item = items.get(task)!.get(w.id);
		const reason =
			!task.file ? `no such task: ${w.task}`
			: !item ? `${fromPlan ? 'changed since plan: no longer' : 'not'} found by the scan${task.error ? ` (the task's scan failed: ${task.error})` : ''}`
			: item.inUse ? `in use by ${item.inUse}`
			: fromPlan && (w.inode ?? null) !== item.inode ? 'changed since plan: another file or folder is in its place'
			: '';
		if (!item) {
			item = {id: w.id, label: w.name ?? '', kb: w.expectedKb ?? null, recommended: false, manual: false, refills: false, detail: '', inUse: '', created: null, inode: null, mtime: null, selected: false, status: 'pending'};
			task.items.push(item);
			items.get(task)!.set(w.id, item);
		}
		if (reason) skipped.push(Object.assign(item, {status: 'skipped', error: reason} as const));
		else item.selected = true;
	}
	// An item that is gone lost its link to the one its size contains: without it the report would add up both.
	for (const w of wanted) {
		const own = items.get(tasks.get(w.task)!)!;
		if (w.includes) own.get(w.id)!.includes ??= own.get(w.includes);
	}
	return skipped;
}
