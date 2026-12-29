// The tasks themselves, for agents: list them, read one, test a task file (syntax, meta, scan; never run),
// and write or delete the user's own tasks. Used by `tmpura tasks` and `tmpura task test` (cli.ts), and by
// the MCP server's task tools. Writing and deleting touch only the user's task folder and keep the previous
// version in the config folder (task-backups/).

import {spawnSync} from 'node:child_process';
import {existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {CONFIG} from './config.ts';
import {isOption, lineError, META_TIMEOUT, metaProblems, PATHS, runScript, SCAN_TIMEOUT, scanLine, scriptError} from './engine.ts';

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
		items: {id: string; label: string; kb: number | null; recommended: boolean; manual: boolean; refills: boolean; includes: string | null; detail: string; inUse: string | null; option: boolean}[];
		notes: string[];
		denied: string[]; // folders it may not read
		restart: {kb: number; exact: boolean; text: string}[];
		invalidLines: {line: number; text: string; problem: string}[];
	} | null;
}

/**
 * Tests a task file: bash -n, then `meta` and `scan` with the same environment tmpura gives them. Never runs
 * `run`. as: the path the file will have (a draft tested before it is put in place), for its id and override.
 */
export async function testTask(path: string, as = path): Promise<TaskTest> {
	const file = resolve(path);
	const id = as.split('/').at(-1)!.replace(/\.sh$/, '');
	const builtIn = join(PATHS.builtInTasks, `${id}.sh`);
	const t: TaskTest = {file, id, ok: false, problems: [], warnings: [], overrides: null, syntax: {ok: false, error: null}, meta: null, scan: null};
	if (!existsSync(file) || !lstatSync(file).isFile()) {
		t.problems.push(`no such file: ${file}`);
		return t;
	}
	if (!file.endsWith('.sh')) t.problems.push('the file name must end in .sh, or tmpura does not load it');
	if (resolve(PATHS.userTasks, `${id}.sh`) === resolve(as) && existsSync(builtIn)) {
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
	const meta = await runScript(file, ['meta'], META_TIMEOUT, ([k, v = '']) => (values[k] = v));
	const metaError = scriptError(meta, 'meta', META_TIMEOUT);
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
		const s: NonNullable<TaskTest['scan']> = {ok: false, error: null, items: [], notes: [], denied: [], restart: [], invalidLines: []};
		let n = 0;
		const scan = await runScript(file, ['scan'], SCAN_TIMEOUT, f => {
			const line = scanLine(f, seen);
			n++;
			if (line.kind === 'invalid') s.invalidLines.push({line: n, text: f.join('\t'), problem: line.problem});
			else if (line.kind === 'note') s.notes.push(line.text);
			else if (line.kind === 'denied') s.denied.push(line.path);
			else if (line.kind === 'restart') s.restart.push({kb: line.kb, exact: line.exact, text: line.text});
			else if (line.kind === 'item') {
				const {kind, inUse, includesMain, ...item} = line;
				s.items.push({refills: values.refills === 'yes', ...item, includes: includesMain ? '@' : null, inUse: inUse || null, option: isOption(item)});
			}
		});
		if (!s.items.some(i => i.id === '@')) for (const i of s.items) i.includes = null; // nothing there to include
		s.error = scriptError(scan, 'scan', SCAN_TIMEOUT);
		s.ok = !s.error && !s.invalidLines.length;
		t.scan = s;
		if (s.error) t.problems.push(`scan failed: ${s.error}`);
		for (const l of s.invalidLines) t.problems.push(lineError(l.line, l.text.split('\t'), l.problem));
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
 * Tests an own task in a temporary folder, and only when the test passes puts it into the user's task folder
 * (only there), keeping the previous version as a backup. A task that fails its test is not activated: the
 * previous version (or none) stays. Returns the full script, the diff against the active version and the test,
 * for the user to see: the task's scan runs as bash on every start of tmpura, and the test already ran it.
 */
export async function writeTask(name: string, content: string) {
	const {id, file} = ownFile(name);
	const dir = mkdtempSync(join(tmpdir(), 'tmpura-task-'));
	try {
		const draft = join(dir, `${id}.sh`);
		writeFileSync(draft, content, {mode: 0o644});
		const test = await testTask(draft, file);
		const builtIn = join(PATHS.builtInTasks, `${id}.sh`);
		const active = existsSync(file);
		const result = {
			id,
			file,
			activated: test.ok,
			created: test.ok && !active,
			backup: null as string | null,
			overrides: existsSync(builtIn) ? builtIn : null,
			script: content,
			diff: active ? diff(file, draft) : null,
			test,
		};
		if (!test.ok) return result;
		mkdirSync(PATHS.userTasks, {recursive: true});
		result.backup = active ? backup(id, file) : null;
		writeFileSync(file, content, {mode: 0o644});
		return result;
	} finally {
		rmSync(dir, {recursive: true, force: true});
	}
}

/** Removes an own task (only from the user's task folder) by moving it to the backups. */
export function deleteTask(name: string) {
	const {id, file} = ownFile(name);
	if (!existsSync(file)) throw new Error(`no own task ${id} in ${PATHS.userTasks} (built-in tasks cannot be deleted)`);
	const builtIn = join(PATHS.builtInTasks, `${id}.sh`);
	return {id, file, backup: backup(id, file), restores: existsSync(builtIn) ? builtIn : null};
}
