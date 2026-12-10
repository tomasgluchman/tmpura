// The tasks themselves, for agents: list them, read one, test a task file (syntax, meta, scan; never run),
// and write or delete the user's own tasks. Used by `tmpura tasks` and `tmpura task test` (cli.ts), and by
// the MCP server's task tools. Writing and deleting touch only the user's task folder and keep the previous
// version in the config folder (task-backups/).

import {spawnSync} from 'node:child_process';
import {existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {CONFIG} from './config.ts';
import {PATHS, runScript, SCAN_TIMEOUT, SECTIONS} from './engine.ts';

export const BACKUP_DIR = join(CONFIG, 'task-backups');

/** A task name as write and delete take it: a file name in the task folder, with or without .sh. */
const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

/** The task id of a name ("x" or "x.sh"); throws for anything that is not a plain file name. */
export function taskId(name: string) {
	const id = name.endsWith('.sh') ? name.slice(0, -3) : name;
	if (!NAME.test(id))
		throw new Error(`not a task name: ${JSON.stringify(name)} (letters, digits, _ and -, optionally ending in .sh; no folders)`);
	return id;
}

const shFiles = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter(f => f.endsWith('.sh')).sort() : []);

export interface TaskFile {
	id: string;
	source: 'built-in' | 'user';
	file: string;
	overrides: string | null; // an own task: the built-in task it replaces
	overriddenBy: string | null; // a built-in task: the own task that replaces it
}

/** Every task file, built-in and own, with the overrides between them. Runs no task code. */
export function listTasks(): TaskFile[] {
	const builtIn = new Map(shFiles(PATHS.builtInTasks).map(f => [f.slice(0, -3), join(PATHS.builtInTasks, f)]));
	const own = new Map(shFiles(PATHS.userTasks).map(f => [f.slice(0, -3), join(PATHS.userTasks, f)]));
	return [
		...[...builtIn].map(([id, file]) => ({id, source: 'built-in' as const, file, overrides: null, overriddenBy: own.get(id) ?? null})),
		...[...own].map(([id, file]) => ({id, source: 'user' as const, file, overrides: builtIn.get(id) ?? null, overriddenBy: null})),
	];
}

/** The script of a task: the own one if there is one (it is the one tmpura loads), else the built-in one. */
export function readTask(name: string) {
	const id = taskId(name);
	const all = listTasks().filter(t => t.id === id);
	const task = all.find(t => t.source === 'user') ?? all[0];
	if (!task) throw new Error(`no task ${id} (tmpura tasks lists them)`);
	return {...task, script: readFileSync(task.file, 'utf8')};
}

// ---------- test ----------

export interface TaskTest {
	file: string;
	id: string;
	ok: boolean; // no problems: the syntax is valid, meta and scan ran, and every line follows the protocol
	problems: string[];
	warnings: string[]; // not errors, but worth telling the user (an override, another platform)
	overrides: string | null; // the built-in task a file of this name replaces in the user's task folder
	syntax: {ok: boolean; error: string | null};
	meta: {ok: boolean; error: string | null; values: Record<string, string>} | null;
	scan: {
		ok: boolean;
		error: string | null;
		items: {id: string; label: string; kb: number | null; recommended: boolean; inUse: string | null; option: boolean}[];
		notes: string[];
		invalidLines: {line: number; text: string; problem: string}[];
	} | null;
}

const META_KEYS = ['title', 'section', 'recommended', 'riskNote', 'command', 'os', 'blockedBy', 'blockedName', 'timeout'];

function metaProblems(v: Record<string, string>) {
	const p: string[] = [];
	for (const k of Object.keys(v)) if (!META_KEYS.includes(k)) p.push(`meta: unknown key "${k}"`);
	if (!v.title) p.push('meta: TITLE is empty');
	if (!(v.section in SECTIONS)) p.push(`meta: SECTION "${v.section ?? ''}" is not one of ${Object.keys(SECTIONS).join(', ')}`);
	if (v.recommended !== 'yes' && v.recommended !== 'no') p.push(`meta: RECOMMENDED "${v.recommended ?? ''}" must be yes or no`);
	if (!/^[1-9]\d*$/.test(v.timeout ?? '')) p.push(`meta: TIMEOUT "${v.timeout ?? ''}" must be a whole number of seconds`);
	return p;
}

/** Why a scan line breaks the protocol (lib/task.sh), '' if it is valid. */
function lineProblem(f: string[], seen: Set<string>) {
	if (f[0] === 'note') return f.length >= 2 ? '' : 'a note needs its text: note<TAB><text>';
	if (f[0] !== 'item') return 'not an item or note line: print other output to stderr';
	if (f.length < 5 || f.length > 6) return `an item line has 5 or 6 tab-separated fields, this one has ${f.length}`;
	const [, kb, rec, id] = f;
	if (!/^(\d+|-)$/.test(kb)) return `size "${kb}" must be a number of kB or -`;
	if (rec !== 'yes' && rec !== 'no') return `recommended "${rec}" must be yes or no`;
	if (!id.startsWith('/') && !id.startsWith('@')) return `item id "${id}" must be an absolute path, @ or @<name>`;
	if (id.startsWith('/') && id.split('/').includes('..')) return `item id "${id}" must not contain ..`;
	if (seen.has(id)) return `item id "${id}" is listed twice`;
	seen.add(id);
	return '';
}

/** Tests a task file: bash -n, then `meta` and `scan` with the same environment tmpura gives them. Never runs `run`. */
export async function testTask(path: string): Promise<TaskTest> {
	const file = resolve(path);
	const id = file.split('/').at(-1)!.replace(/\.sh$/, '');
	const builtIn = join(PATHS.builtInTasks, `${id}.sh`);
	const t: TaskTest = {file, id, ok: false, problems: [], warnings: [], overrides: null, syntax: {ok: false, error: null}, meta: null, scan: null};
	if (!existsSync(file) || !lstatSync(file).isFile()) {
		t.problems.push(`no such file: ${file}`);
		return t;
	}
	if (!file.endsWith('.sh')) t.problems.push('the file name must end in .sh, or tmpura does not load it');
	if (resolve(PATHS.userTasks, `${id}.sh`) === file && existsSync(builtIn)) {
		t.overrides = builtIn;
		t.warnings.push(`replaces the built-in task ${id} (${builtIn})`);
	}

	const syntax = spawnSync('bash', ['-n', file], {encoding: 'utf8', timeout: 10000});
	t.syntax = {ok: syntax.status === 0, error: syntax.status === 0 ? null : syntax.stderr.trim() || `bash -n failed (${syntax.error?.message ?? `exit code ${syntax.status}`})`};
	if (!t.syntax.ok) {
		t.problems.push(`syntax: ${t.syntax.error}`);
		return t;
	}

	const values: Record<string, string> = {};
	const meta = await runScript(file, ['meta'], 10, ([k, v = '']) => (values[k] = v));
	const metaError = meta.timedOut ? 'meta took longer than 10 s' : meta.code !== 0 ? meta.stderr || `exit code ${meta.code}` : null;
	t.meta = {ok: !metaError, error: metaError, values};
	if (metaError) {
		t.problems.push(`meta failed: ${metaError}`);
		return t;
	}
	t.problems.push(...metaProblems(values));
	if (values.os && !values.os.split(' ').includes(process.platform))
		t.warnings.push(`OS is "${values.os}": tmpura does not load it on ${process.platform}, so its scan was not run`);
	else {
		const seen = new Set<string>();
		const s: NonNullable<TaskTest['scan']> = {ok: false, error: null, items: [], notes: [], invalidLines: []};
		let n = 0;
		const scan = await runScript(file, ['scan'], SCAN_TIMEOUT, f => {
			n++;
			if (f.length === 1 && f[0] === '') return;
			const problem = lineProblem(f, seen);
			if (problem) s.invalidLines.push({line: n, text: f.join('\t'), problem});
			else if (f[0] === 'note') s.notes.push(f[1]);
			else s.items.push({id: f[3], label: f[5] ?? '', kb: f[1] === '-' ? null : Number(f[1]), recommended: f[2] === 'yes', inUse: f[4] || null, option: f[3].startsWith('@') && f[3] !== '@'});
		});
		s.error = scan.timedOut ? `scan took longer than ${SCAN_TIMEOUT} s` : scan.code !== 0 ? scan.stderr || `exit code ${scan.code}` : null;
		s.ok = !s.error && !s.invalidLines.length;
		t.scan = s;
		if (s.error) t.problems.push(`scan failed: ${s.error}`);
		for (const l of s.invalidLines) t.problems.push(`scan line ${l.line}: ${l.problem}: ${JSON.stringify(l.text)}`);
	}
	t.ok = !t.problems.length;
	return t;
}

// ---------- write, delete ----------

const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);

/** The path of an own task by name; refuses a name that is not a plain file name, and a symlink in its place. */
function ownFile(name: string) {
	const id = taskId(name);
	const file = join(PATHS.userTasks, `${id}.sh`);
	if (existsSync(file) && lstatSync(file).isSymbolicLink()) throw new Error(`${file} is a symlink: change the file it points to yourself`);
	return {id, file};
}

/** Moves the current version of an own task to the backups; returns the backup's path. */
function backup(id: string, file: string) {
	mkdirSync(BACKUP_DIR, {recursive: true});
	let target = join(BACKUP_DIR, `${id}.${stamp()}.sh`);
	for (let n = 2; existsSync(target); n++) target = join(BACKUP_DIR, `${id}.${stamp()}-${n}.sh`);
	renameSync(file, target);
	return target;
}

const diff = (before: string, after: string) =>
	spawnSync('diff', ['-u', '--label', 'before', '--label', 'after', before, after], {encoding: 'utf8'}).stdout;

/**
 * Writes an own task into the user's task folder (only there), keeping the previous version as a backup, then
 * tests it. Returns the full script, the diff against the previous version and the test, for the user to see:
 * the task's scan runs as bash on every start of tmpura.
 */
export async function writeTask(name: string, content: string) {
	const {id, file} = ownFile(name);
	mkdirSync(PATHS.userTasks, {recursive: true});
	const previous = existsSync(file) ? backup(id, file) : null;
	writeFileSync(file, content, {mode: 0o644});
	const builtIn = join(PATHS.builtInTasks, `${id}.sh`);
	return {
		id,
		file,
		created: !previous,
		backup: previous,
		overrides: existsSync(builtIn) ? builtIn : null,
		script: content,
		diff: previous ? diff(previous, file) : null,
		test: await testTask(file),
	};
}

/** Removes an own task (only from the user's task folder) by moving it to the backups. */
export function deleteTask(name: string) {
	const {id, file} = ownFile(name);
	if (!existsSync(file)) throw new Error(`no own task ${id} in ${PATHS.userTasks} (built-in tasks cannot be deleted)`);
	const builtIn = join(PATHS.builtInTasks, `${id}.sh`);
	return {id, file, backup: backup(id, file), restores: existsSync(builtIn) ? builtIn : null};
}
