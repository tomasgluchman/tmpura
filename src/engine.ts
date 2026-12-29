// Engine: loads tasks, scans their items and runs the selected ones. The script protocol is described
// in lib/task.sh and lib/analyze-darwin.sh. State is mutable; onChange is called after every change.

import {type ChildProcessWithoutNullStreams, spawn, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statfsSync, writeFileSync} from 'node:fs';
import {arch, cpus, homedir, hostname, release, totalmem, userInfo} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {CONFIG, settings} from './config.ts';
import {type Restart, restartAdvice, restartBlock} from './restart.ts';

export {CONFIG};

export type Section = 'caches' | 'installs' | 'files' | 'services';
export const SECTIONS: Record<Section, string> = {
	caches: 'Caches & logs',
	installs: 'Installations',
	files: 'Files',
	services: 'System services',
};
export type Level = 'none' | 'recommended' | 'all';
export const LEVELS: Level[] = ['none', 'recommended', 'all'];

export interface Item {
	id: string; // path, "@" (the task's command), "@@<name>" (one of its commands) or "@<name>" (an optional extra command)
	label: string; // shown instead of the id ('' = the id or the task's command)
	kb: number | null; // null = unknown size
	recommended: boolean;
	manual: boolean; // gone for good or slow to get back: no level selects it, only the user, one by one
	refills: boolean; // cleaning it frees space only for a while: it fills up again with use (a cache)
	includes?: Item; // the task's own item ("@"), when this option's size contains it: sumKb counts it once
	detail: string; // why it may be safe to clean and what is lost, '' = see the task's risk note
	inUse: string; // name of the app that has it open, '' = free
	created: number | null; // ms, for paths only
	inode: string | null; // "<device>:<inode>" at the scan, for paths only: the run skips a path that has another one now
	mtime: number | null; // ms, for paths only (recorded, not compared: a cache that grew is still the same item)
	selected: boolean;
	status: 'pending' | 'ok' | 'err' | 'skipped' | 'interrupted'; // interrupted: the script ended during the item, which may be half done
	error?: string; // why it failed, was skipped or interrupted
	freedKb?: number; // change of free space while it ran
}

export interface Task {
	id: string;
	file: string;
	title: string;
	section: Section;
	riskNote: string;
	command: string;
	recommended: boolean;
	refills: 'yes' | 'no'; // REFILLS, the default for its items
	blockedBy: string; // BLOCKED_BY
	blockedName: string; // BLOCKED_NAME
	source: 'built-in' | 'user';
	timeout: number;
	state: 'waiting' | 'scanning' | 'ready' | 'empty' | 'error' | 'running' | 'done';
	notes: string[];
	denied: string[]; // folders the scan may not read (macOS privacy protection): what they hold is missing
	restarts: {kb: number; exact: boolean; text: string}[]; // what the app removes itself when it restarts
	items: Item[];
	error?: string;
	timedOut?: boolean; // the error is a scan that took too long
	metaError?: string; // meta failed or is not valid: the task is shown with this error and never scanned
}

/** Who started a run, for the reports. */
export interface Origin {
	via: 'dashboard' | 'headless' | 'cli' | 'mcp';
	terminal?: boolean; // headless: started in a terminal, not by cron, launchd or a script
	level?: Level; // headless: the level it cleaned up to
	client?: string; // mcp: the client's name
}

export const originText = (o: Origin) =>
	o.via === 'headless' ? `headless (${o.terminal ? 'terminal' : 'no terminal: cron, launchd or a script'})${o.level ? `, level ${o.level}` : ''}`
	: o.via === 'mcp' ? `MCP${o.client ? ` (${o.client})` : ''}`
	: o.via === 'cli' ? 'CLI' : o.via;

export interface Bar {
	caption: string; // e.g. "of 460 GB"
	segments: {label: string; kb: number; color: string}[]; // color "none" = empty
}

export interface Block {
	level: 'warn' | 'info';
	title: string;
	bars: Bar[];
	text: string[];
	command: string;
	rows: {label: string; copy: string}[];
}

export const ROOT = join(import.meta.dirname, '..');
export const VERSION: string = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
const LIB = join(ROOT, 'lib');
export const SCAN_TIMEOUT = 120;
const SCAN_CONCURRENCY = 4;
const ANALYSIS_TIMEOUT = 300;
export const LOG_DIR = process.platform === 'darwin' ? join(homedir(), 'Library/Logs/tmpura') : join(CONFIG, 'logs');
export const REPORT_DIR = join(LOG_DIR, 'reports');
export const taskHash = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
/** Where things live, for --help (users and agents writing their own tasks look here). */
export const PATHS = {userTasks: settings.tasksDir, guide: join(ROOT, 'TASKS.md'), agentGuide: join(ROOT, 'AGENT_GUIDE.md'), skill: join(ROOT, 'skills/tmpura/SKILL.md'), json: join(ROOT, 'JSON.md'), lib: LIB, builtInTasks: join(ROOT, 'tasks'), logs: LOG_DIR};
export const SCHEMA = 1; // version of the JSON formats (JSON.md)
export const PLAN_HOURS = 24; // a plan older than this is refused
/** Thins Time Machine local snapshots, which keep a copy of what other tasks delete: it runs after them. */
export const THIN_TASK = 'tm_snapshots';

export const freeKb = () => {
	const s = statfsSync(homedir());
	return Math.floor((s.bavail * s.bsize) / 1024);
};

/** An optional extra command of a task ("also: …"): never selected with its task, only on its own. */
export const isOption = (i: {id: string}) => /^@[^@]/.test(i.id);
export const itemName = (t: Task, i: Item) => i.label || (i.id === '@' ? t.command || t.title : i.id);
export const signedKb = (kb: number) => (kb < 0 ? `−${humanKb(-kb)}` : `+${humanKb(kb)}`);

/** Analysis findings as plain lines. */
export const blockLines = (blocks: Block[]) => blocks.flatMap(b => [
	`${b.level === 'warn' ? '!' : '•'} ${b.title}`,
	...b.text.map(t => `    ${t}`),
	...b.bars.map(bar => `    ${bar.segments.map(x => `${x.label} ${humanKb(x.kb)}`).join(' · ')} (${bar.caption})`),
	...(b.command ? [`    $ ${b.command}`] : []),
	...b.rows.map(r => `    ${r.label}`),
]);

/** Analysis findings for JSON (JSON.md). */
export const findingsJson = (blocks: Block[]) => blocks.map(b => ({
	level: b.level,
	title: b.title,
	text: b.text,
	command: b.command || null,
	bars: b.bars,
	rows: b.rows.map(r => {
		const pid = /^kill (\d+)$/.exec(r.copy)?.[1];
		return {label: r.label.trim(), value: r.copy, kind: r.copy.startsWith('/') ? 'path' : 'command', ...(pid ? {pid: Number(pid)} : {})};
	}),
}));

export const ACCESS_HELP = 'macOS does not let tmpura read there, so what these folders hold is missing from the results. To allow it: System Settings → Privacy & Security → Full Disk Access, turn on your terminal app, then quit the terminal and open it again.';
const ACCESS_COMMAND = 'open "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"';

/** kB of the items together (unknown sizes count as 0). An option that includes another item of the list counts it once. */
export const sumKb = (items: Item[]) => {
	const all = new Set(items);
	return items.reduce((s, i) => s + (i.kb ?? 0) - (i.includes && all.has(i.includes) ? Math.min(i.kb ?? 0, i.includes.kb ?? 0) : 0), 0);
};

/** kB of the items that fill up again with use. */
export const refillKb = (items: Item[]) => sumKb(items.filter(i => i.refills));

export const humanKb = (kb: number | null) => {
	if (kb === null) return '?';
	if (kb >= 1048576) return `${(kb / 1048576).toFixed(1)} GB`;
	if (kb >= 1024) return `${Math.floor(kb / 1024)} MB`;
	return `${kb} kB`;
};

// Task variables (lib/task.sh) must come from the task file only: an exported RECOMMENDED=yes would mark
// any task recommended, and Windows sets OS for every process.
const TASK_VARS = ['TITLE', 'SECTION', 'RECOMMENDED', 'RISK_NOTE', 'COMMAND', 'REFILLS', 'OS', 'BLOCKED_BY', 'BLOCKED_NAME', 'BLOCKED_ALL', 'TIMEOUT'];
const scriptEnv = Object.fromEntries(Object.entries({...process.env, TMPURA_LIB: LIB}).filter(([k]) => !TASK_VARS.includes(k)));
const KILL_GRACE_MS = 5000;
const live = new Set<number>(); // process groups of running scripts

/** Ends every running script (on exit: they run in their own process groups and would outlive tmpura). */
export function killScripts() {
	for (const pid of live) {
		try {
			process.kill(-pid, 'SIGKILL');
		} catch {}
	}
}

/**
 * Runs a script and passes every stdout line, split on tabs, to onLine. After the limit it terminates the
 * whole process group, and kills it if it is still there after a grace period. stdin is either the whole
 * input, or a function that gets the process and writes input itself.
 */
export function runScript(
	file: string,
	args: string[],
	timeoutSec: number,
	onLine: (fields: string[]) => void,
	stdin: string | ((child: ChildProcessWithoutNullStreams) => void) = '',
): Promise<{code: number | null; stderr: string; timedOut: boolean}> {
	return new Promise(resolve => {
		const child = spawn('bash', [file, ...args], {detached: true, stdio: ['pipe', 'pipe', 'pipe'], env: scriptEnv});
		const pid = child.pid;
		let stderr = '';
		let timedOut = false;
		let killTimer: NodeJS.Timeout | undefined;
		const signal = (sig: NodeJS.Signals) => {
			try {
				process.kill(-pid!, sig);
			} catch {}
		};
		const timer = setTimeout(() => {
			timedOut = true;
			signal('SIGTERM');
			killTimer = setTimeout(() => signal('SIGKILL'), KILL_GRACE_MS);
		}, timeoutSec * 1000);
		const done = (code: number | null, error = '') => {
			clearTimeout(timer);
			clearTimeout(killTimer);
			if (pid) live.delete(pid);
			resolve({code, stderr: error || stderr.trim(), timedOut});
		};
		if (pid) live.add(pid);
		child.on('error', e => done(null, e.message)); // bash missing or not startable
		child.stdin.on('error', () => {}); // the script exited before reading all input; its result tells
		child.stderr.on('data', d => (stderr += d));
		createInterface({input: child.stdout}).on('line', line => onLine(line.split('\t')));
		child.on('close', code => done(code));
		if (!pid) return;
		if (typeof stdin === 'string') child.stdin.end(stdin);
		else stdin(child);
	});
}

// ---------- task protocol (lib/task.sh): one reading of meta and scan output, for tmpura and `task test` ----------

export const META_TIMEOUT = 10;
const META_KEYS = ['title', 'section', 'recommended', 'riskNote', 'command', 'os', 'blockedBy', 'blockedName', 'refills', 'timeout'];
const TIMEOUT_HINT = 'what it found until then is listed, but no level selects it; if macOS asked for access to a folder, answer that and scan again';

/** Why a task script's meta or scan failed (timeout, exit code), null if it did not. */
export function scriptError(r: {code: number | null; stderr: string; timedOut: boolean}, what: 'meta' | 'scan', limitSec: number) {
	return r.timedOut ? `${what} took longer than ${limitSec} s${what === 'scan' ? ` (${TIMEOUT_HINT})` : ''}` : r.code !== 0 ? r.stderr || `exit code ${r.code}` : null;
}

/** What is wrong with a task's meta values. */
export function metaProblems(v: Record<string, string>) {
	const p: string[] = [];
	for (const k of Object.keys(v)) if (!META_KEYS.includes(k)) p.push(`meta: unknown key "${k}"`);
	if (!v.title) p.push('meta: TITLE is empty');
	if (!(v.section in SECTIONS)) p.push(`meta: SECTION "${v.section ?? ''}" is not one of ${Object.keys(SECTIONS).join(', ')}`);
	if (v.recommended !== 'yes' && v.recommended !== 'no') p.push(`meta: RECOMMENDED "${v.recommended ?? ''}" must be yes or no`);
	if (v.refills !== undefined && v.refills !== 'yes' && v.refills !== 'no') p.push(`meta: REFILLS "${v.refills}" must be yes or no`);
	if (!/^[1-9]\d*$/.test(v.timeout ?? '')) p.push(`meta: TIMEOUT "${v.timeout ?? ''}" must be a whole number of seconds`);
	return p;
}

export type ScanLine =
	| {kind: 'item'; id: string; label: string; kb: number | null; recommended: boolean; manual: boolean; detail: string; inUse: string; refills?: boolean; includesMain: boolean}
	| {kind: 'denied'; path: string}
	| {kind: 'note'; text: string}
	| {kind: 'restart'; kb: number; exact: boolean; text: string}
	| {kind: 'blank'}
	| {kind: 'invalid'; problem: string};

/** One scan line, split on tabs. seen: the item ids so far (a duplicate is invalid). */
export function scanLine(f: string[], seen: Set<string>): ScanLine {
	const invalid = (problem: string) => ({kind: 'invalid', problem}) as const;
	if (f.length === 1 && f[0] === '') return {kind: 'blank'};
	if (f[0] === 'note') return f.length >= 2 ? {kind: 'note', text: f[1]} : invalid('a note needs its text: note<TAB><text>');
	if (f[0] === 'restart') {
		const [, kb, precision, text] = f;
		return f.length === 4 && /^\d+$/.test(kb) && (precision === 'exact' || precision === 'rough') && text
			? {kind: 'restart', kb: Number(kb), exact: precision === 'exact', text}
			: invalid('a restart line is restart<TAB><kB><TAB><exact|rough><TAB><text>');
	}
	if (f[0] === 'denied') return f.length === 2 && f[1].startsWith('/') ? {kind: 'denied', path: f[1]} : invalid('a denied line is denied<TAB><absolute path>');
	if (f[0] !== 'item') return invalid('not an item, note, denied or restart line: print other output to stderr');
	if (f.length < 5 || f.length > 9) return invalid(`an item line has 5 to 9 tab-separated fields, this one has ${f.length}`);
	const [, kb, rec, id, inUse, label = '', detail = '', refills, includesMain = 'no'] = f;
	if (!/^(\d+|-)$/.test(kb)) return invalid(`size "${kb}" must be a number of kB or -`);
	if (rec !== 'yes' && rec !== 'no' && rec !== 'manual') return invalid(`recommended "${rec}" must be yes, no or manual`);
	if (refills !== undefined && refills !== 'yes' && refills !== 'no') return invalid(`refills "${refills}" must be yes or no`);
	if (includesMain !== 'yes' && includesMain !== 'no') return invalid(`"includes @" ${JSON.stringify(includesMain)} must be yes or no`);
	if (!id.startsWith('/') && !id.startsWith('@')) return invalid(`item id "${id}" must be an absolute path, @, @@<name> or @<name>`);
	if (id.startsWith('/') && id.split('/').includes('..')) return invalid(`item id "${id}" must not contain ..`);
	if (seen.has(id)) return invalid(`item id "${id}" is listed twice`);
	seen.add(id);
	return {kind: 'item', id, label, kb: kb === '-' ? null : Number(kb), recommended: rec === 'yes', manual: rec === 'manual', detail, inUse, includesMain: includesMain === 'yes', ...(refills === undefined ? {} : {refills: refills === 'yes'})};
}

/** The message for an invalid scan line (line counts from 1). */
export const lineError = (n: number, f: string[], problem: string) => `scan line ${n}: ${problem}: ${JSON.stringify(f.join('\t'))}`;

async function inPool<T>(list: T[], size: number, fn: (x: T) => Promise<void>) {
	const queue = [...list];
	await Promise.all(Array.from({length: size}, async () => {
		for (let x = queue.shift(); x !== undefined; x = queue.shift()) await fn(x);
	}));
}

/** Creation time, identity and modification time of a path item; nulls for commands and missing paths. */
export const pathInfo = (id: string) => {
	if (!id.startsWith('/')) return {created: null, inode: null, mtime: null};
	try {
		const s = lstatSync(id, {bigint: true});
		return {created: Number(s.birthtimeMs || s.mtimeMs), inode: `${s.dev}:${s.ino}`, mtime: Number(s.mtimeMs)};
	} catch {
		return {created: null, inode: null, mtime: null};
	}
};

/** Why a path item must not be cleaned now: it is gone, or another file or folder took its place since the scan. */
const changed = (i: Item) => {
	if (!i.id.startsWith('/')) return '';
	const now = pathInfo(i.id).inode;
	return now === null ? 'it is gone' : now !== i.inode ? 'another file or folder is in its place' : '';
};

/** OS, CPU and memory, for reports and scans. */
export function systemInfo() {
	const os = process.platform === 'darwin'
		? `macOS ${spawnSync('sw_vers', ['-productVersion']).stdout?.toString().trim()} (Darwin ${release()})`
		: `${process.platform} ${release()}`;
	return {os, platform: process.platform, arch: arch(), cpu: cpus()[0]?.model ?? '?', ramGb: Math.round(totalmem() / 2 ** 30)};
}

const LOW_FREED_MIN_KB = 50 * 1024; // below this, a gap between expected and measured is noise

/** Swap in use (macOS), null elsewhere. Swap files live on the same disk, so growing swap eats free space. */
function swapUsedKb() {
	if (process.platform !== 'darwin') return null;
	const used = /used = ([\d.]+)M/.exec(spawnSync('sysctl', ['-n', 'vm.swapusage']).stdout?.toString() ?? '');
	return used ? Math.round(Number(used[1]) * 1024) : null;
}

/** Time Machine local snapshots, if the newest one was taken before `started`: then they keep files deleted since. */
function snapshotsBefore(started: Date) {
	if (process.platform !== 'darwin') return null;
	const snapshots = spawnSync('tmutil', ['listlocalsnapshots', '/']).stdout?.toString().match(/com\.apple\.TimeMachine\.\d{4}-\d\d-\d\d-\d{6}/g) ?? [];
	const newest = snapshots.map(s => s.slice(-17)).sort().at(-1);
	if (!newest) return null;
	const [, y, mo, d, h, mi] = /(\d{4})-(\d\d)-(\d\d)-(\d\d)(\d\d)/.exec(newest)!;
	return new Date(+y, +mo - 1, +d, +h, +mi) < started ? {count: snapshots.length, newest: `${h}:${mi}`} : null;
}

/**
 * Possible reasons why the free space grew by less than the cleaned size. tmpura cannot measure how much
 * each one holds, so none of them is given as the amount.
 */
function explainLowFreed(snapshots: ReturnType<typeof snapshotsBefore>, freed: number, swapAtRun: number | null) {
	const why: string[] = [];
	if (snapshots) {
		const n = snapshots.count === 1 ? '1 local snapshot' : `${snapshots.count} local snapshots`;
		why.push(`Time Machine has ${n} taken before the run (newest ${snapshots.newest}): they can keep a copy of deleted files until macOS removes them, usually within a day. If they do, "Time Machine: thin local snapshots" frees it now.`);
	}
	const swapNow = swapUsedKb();
	if (swapAtRun !== null && swapNow !== null && swapNow - swapAtRun > 100 * 1024)
		why.push(`Swap grew by ${humanKb(swapNow - swapAtRun)} during the run; swap files take space on the same disk. Quitting memory-heavy apps shrinks it (see Analysis).`);
	if (freed < -10 * 1024) why.push(`Free space went down by ${humanKb(-freed)} during the run: other apps (or swap) wrote more than was deleted.`);
	why.push('Items moved to the Trash take their space until it is emptied; other apps may have written to the disk meanwhile; files shared with copies (APFS clones, hard links) free less than their size.');
	return why;
}

export class Engine {
	tasks: Task[] = [];
	blocks: Block[] = []; // of the analysis script
	restarts: Restart[] = []; // of adviseRestart()
	private analysisDenied: string[] = []; // folders the analysis may not read
	analysisError = ''; // why the analysis is incomplete, '' = it is complete
	analyzing = false;
	freeBefore = freeKb();
	freeNow = this.freeBefore;
	freeAtRun = this.freeBefore; // free space when the last run started
	current: {task: Task; item?: Item} | null = null; // what the run works on now
	stopping = false; // stop() was called: finish the current item, skip the rest
	runLog: string[] = []; // every line of the last run
	reportFile = ''; // report of the last run (.txt; the .json one is next to it)
	planFile = ''; // plan the last dry run wrote
	planId = '';
	sudo: {task: string; command: string; warning: string}[] = []; // commands of the last run that need root
	why: string[] = []; // reasons the last run freed less than expected
	notFreeKb: number | null = null; // cleaned by the last run, but not (yet) seen in the free space; the cause is not measured
	runStarted = 0; // ms
	runEnded = 0;
	log: string[] = []; // last lines, for display
	running = false; // a run is in progress
	update?: string; // newer tmpura version, if one is known (see update.ts)
	readonly dryRun: boolean;
	private onLog?: (line: string) => void;
	private logFile: string | null;

	/** dailyLog: append to the daily log (default: unless a dry run). */
	constructor(
		private onChange: () => void,
		opts: {dryRun?: boolean; onLog?: (line: string) => void; dailyLog?: boolean} = {},
	) {
		this.dryRun = opts.dryRun ?? false;
		this.onLog = opts.onLog;
		this.logFile = (opts.dailyLog ?? !this.dryRun) ? join(LOG_DIR, `${new Date().toISOString().slice(0, 10)}.log`) : null;
		if (this.logFile) mkdirSync(LOG_DIR, {recursive: true});
	}

	note(line: string) {
		this.log = [...this.log.slice(-49), line];
		if (this.running) this.runLog.push(line);
		this.onLog?.(line);
		if (this.logFile) appendFileSync(this.logFile, `${new Date().toTimeString().slice(0, 8)} ${line}\n`);
		this.onChange();
	}

	/**
	 * Built-in tasks plus the user's own from the task folder (config.ts); a user task replaces a built-in one
	 * of the same name. only: load just these task ids (their file name), without running the others' meta.
	 */
	async load(only?: Set<string>) {
		const files = new Map<string, [string, Task['source']]>();
		for (const [dir, source] of [[PATHS.builtInTasks, 'built-in'], [PATHS.userTasks, 'user']] as const) {
			if (!existsSync(dir)) continue;
			for (const f of readdirSync(dir).filter(f => f.endsWith('.sh') && (!only || only.has(f.slice(0, -3))))) files.set(f.slice(0, -3), [join(dir, f), source]);
		}
		const tasks = await Promise.all([...files].map(async ([id, [file, source]]) => {
			const meta: Record<string, string> = {};
			const r = await runScript(file, ['meta'], META_TIMEOUT, ([k, v = '']) => (meta[k] = v));
			if (meta.os && !meta.os.split(' ').includes(process.platform)) return null;
			const failed = scriptError(r, 'meta', META_TIMEOUT);
			const metaError = failed ? `meta failed: ${failed}` : metaProblems(meta).join('; ') || undefined;
			return {
				id,
				file,
				title: meta.title || id,
				section: (meta.section in SECTIONS ? meta.section : 'caches') as Section,
				riskNote: meta.riskNote ?? '',
				command: meta.command ?? '',
				recommended: meta.recommended === 'yes',
				refills: meta.refills === 'yes' ? 'yes' : 'no',
				blockedBy: meta.blockedBy ?? '',
				blockedName: meta.blockedName ?? '',
				source,
				timeout: Number(meta.timeout) || 900,
				state: 'waiting',
				notes: [],
				denied: [],
				restarts: [],
				items: [],
				metaError,
			} satisfies Task;
		}));
		const order = Object.keys(SECTIONS);
		this.tasks = tasks
			.filter(t => t !== null)
			.sort((a, b) => order.indexOf(a.section) - order.indexOf(b.section) || a.title.localeCompare(b.title));
		this.onChange();
	}

	/** Forgets scan and analysis results, so scan() and analyze() can run again. */
	reset() {
		for (const t of this.tasks) Object.assign(t, {state: 'waiting', items: [], notes: [], denied: [], restarts: [], error: undefined, timedOut: undefined});
		this.blocks = [];
		this.restarts = [];
		this.analysisDenied = [];
		this.analysisError = '';
		this.freeNow = freeKb();
		this.onChange();
	}

	async scan() {
		this.note(`== scan (free ${humanKb(this.freeNow)}) ==`);
		await inPool(this.tasks, SCAN_CONCURRENCY, t => this.scanTask(t));
	}

	private async scanTask(t: Task) {
		if (t.metaError) {
			Object.assign(t, {state: 'error', error: t.metaError});
			return this.onChange();
		}
		t.state = 'scanning';
		this.onChange();
		const seen = new Set<string>();
		const invalid: string[] = [];
		const including: Item[] = []; // options whose size contains the task's own item
		let n = 0;
		const result = await runScript(t.file, ['scan'], SCAN_TIMEOUT, f => {
			const line = scanLine(f, seen);
			n++;
			if (line.kind === 'item') {
				const {kind, includesMain, ...item} = line;
				const added: Item = {refills: t.refills === 'yes', ...item, ...pathInfo(item.id), selected: false, status: 'pending'};
				t.items.push(added);
				if (includesMain) including.push(added);
			} else if (line.kind === 'note') t.notes.push(line.text);
			else if (line.kind === 'denied') t.denied.push(line.path);
			else if (line.kind === 'restart') t.restarts.push(line);
			else if (line.kind === 'invalid') invalid.push(lineError(n, f, line.problem));
		});
		// Linked now: the task may print the option before its own item.
		const main = t.items.find(i => i.id === '@');
		if (main) for (const i of including) i.includes = main;
		t.items.sort((a, b) => (b.kb ?? 0) - (a.kb ?? 0));
		// A scan that failed or broke the protocol may have hidden items: never selected by a level.
		const error = scriptError(result, 'scan', SCAN_TIMEOUT) ?? (invalid.length ? invalid.join('; ') : null);
		if (error) Object.assign(t, {state: 'error', error, timedOut: result.timedOut});
		else t.state = t.items.length ? 'ready' : 'empty';
		this.onChange();
	}

	/** After scan(): which apps to quit or restart to free space. */
	async adviseRestart() {
		this.restarts = await restartAdvice(this.tasks);
		this.onChange();
	}

	/** Folders that tasks or the analysis may not read. */
	get denied() {
		return [...new Set([...this.tasks.flatMap(t => t.denied), ...this.analysisDenied])].sort();
	}

	/** Every finding: what is missing from the results and the restart advice first, then the analysis. */
	get findings() {
		const missing: Block[] = [];
		const warn = (title: string, text: string[], command = '', rows: Block['rows'] = []) => missing.push({level: 'warn', title, bars: [], text, command, rows});
		const {denied} = this;
		if (denied.length) warn(`No access to ${denied.length} folder${denied.length === 1 ? '' : 's'}`, [ACCESS_HELP], ACCESS_COMMAND, denied.map(p => ({label: p.replace(homedir(), '~'), copy: p})));
		if (this.analysisError) warn('The analysis is incomplete', [`${this.analysisError} The findings below are what it got to; others are missing. Scan again to retry.`]);
		const restart = restartBlock(this.restarts);
		return [...missing, ...(restart ? [restart] : []), ...this.blocks];
	}

	async analyze() {
		const file = join(LIB, `analyze-${process.platform}.sh`);
		if (!existsSync(file)) return;
		this.analyzing = true;
		this.onChange();
		const result = await runScript(file, [], ANALYSIS_TIMEOUT, ([kind, a = '', b = '', ...rest]) => {
			const block = this.blocks.at(-1);
			if (kind === 'denied') return void this.analysisDenied.push(a);
			if (kind === 'block') this.blocks.push({level: a === 'warn' ? 'warn' : 'info', title: b, bars: [], text: [], command: '', rows: []});
			else if (!block) return;
			else if (kind === 'text') block.text.push(a);
			else if (kind === 'cmd') block.command = a;
			else if (kind === 'row') block.rows.push({label: a, copy: b});
			else if (kind === 'bar') {
				const fields = [b, ...rest];
				const segments = [];
				for (let n = 0; n + 2 < fields.length; n += 3) segments.push({label: fields[n], kb: Number(fields[n + 1]) || 0, color: fields[n + 2]});
				block.bars.push({caption: a, segments});
			}
			this.onChange();
		});
		if (result.timedOut) this.analysisError = `It took longer than ${ANALYSIS_TIMEOUT} s and was stopped.`;
		else if (result.code !== 0) this.analysisError = `It failed: ${result.stderr.split('\n').at(-1) || `exit code ${result.code}`}.`;
		this.analyzing = false;
		this.onChange();
	}

	selectable = (i: Item) => !i.inUse && i.status === 'pending';

	/**
	 * Selects every free item up to the level, deselects the rest. Manual items are never selected by a level.
	 * only: the items to change (those the item list shows); the others keep their selection.
	 */
	select(level: Level, only?: Item[]) {
		const shown = only && new Set(only);
		for (const t of this.tasks)
			// Items of a failed or unfinished scan can still be selected by hand, never by a level. The error stays
			// when a run of such an item changes the state.
			for (const i of t.items) if (!shown || shown.has(i)) i.selected = this.selectable(i) && !t.error && t.state !== 'waiting' && t.state !== 'scanning' && !i.manual && (level === 'all' || (level === 'recommended' && i.recommended));
		this.onChange();
	}

	selected() {
		return this.tasks.flatMap(t => t.items.filter(i => i.selected && this.selectable(i)));
	}

	/** The item that thins Time Machine local snapshots, if the scan found some. */
	thinItem() {
		return this.tasks.find(t => t.id === THIN_TASK)?.items.find(i => i.id === '@' && this.selectable(i));
	}

	/** Ends the run after the current item. Skipped items stay pending and selected. */
	stop() {
		this.stopping = true;
		this.onChange();
	}

	private skip(t: Task, i: Item, reason: string) {
		Object.assign(i, {status: 'skipped', error: reason});
		this.note(`    – ${itemName(t, i)}: skipped, ${reason}`);
	}

	/**
	 * Runs the selected items task by task. A failed item does not stop the others. Items go to the task
	 * script one by one, so stop() can end the input after the current one. Right before a path item runs,
	 * its identity is compared with the scan: a path that is gone or was replaced is skipped, never cleaned.
	 * skipped: items left out before the run (a plan check), listed in the report. plan: the plan this run executes.
	 */
	async run(origin: Origin, skipped: Item[] = [], plan = '') {
		const selected = this.selected();
		const started = new Date();
		this.freeAtRun = this.freeNow = freeKb();
		this.runLog = [];
		this.sudo = [];
		this.why = [];
		this.notFreeKb = null;
		this.planFile = this.planId = '';
		this.runStarted = started.getTime();
		const swapAtRun = swapUsedKb();
		this.running = true;
		this.stopping = false;
		this.note(`== cleanup${this.dryRun ? ' (dry run)' : ''}${plan ? `, plan ${plan}` : ''} ==`);
		const thin = this.thinItem();
		if (selected.length && thin && !thin.selected)
			this.note(`· Time Machine local snapshots keep a copy of what this run cleans: the space comes free as macOS removes them, usually within a day. To free it now, also select "${this.taskOf(thin).title}".`);
		const ownerOf = this.owners();
		for (const i of skipped) this.note(`    – ${itemName(ownerOf(i), i)}: skipped, ${i.error}`);
		// Thinning snapshots last frees what the tasks before it deleted.
		for (const t of [...this.tasks.filter(t => t.id !== THIN_TASK), ...this.tasks.filter(t => t.id === THIN_TASK)]) {
			const items = t.items.filter(i => i.selected && this.selectable(i));
			if (!items.length || this.stopping) continue;
			t.state = 'running';
			this.current = {task: t};
			this.note(`→ ${t.title} (${items.length} item${items.length === 1 ? '' : 's'}, ~${humanKb(sumKb(items))})`);
			if (this.dryRun) {
				for (const i of items) {
					if (this.stopping) break;
					const why = changed(i);
					if (why) {
						this.skip(t, i, `changed since scan: ${why}`);
						continue;
					}
					i.status = 'ok';
					this.note(`    (dry run) ${itemName(t, i)} (${humanKb(i.kb)})`);
				}
			} else {
				const byId = new Map(items.map(i => [i.id, i]));
				const queue = [...items];
				let proc: ChildProcessWithoutNullStreams;
				const feed = () => {
					if (proc.stdin.writableEnded) return;
					for (let next = this.stopping ? undefined : queue.shift(); next; next = this.stopping ? undefined : queue.shift()) {
						const why = changed(next);
						if (!why) return void proc.stdin.write(`${next.id}\0`);
						this.skip(t, next, `changed since scan: ${why}`);
					}
					proc.stdin.end();
				};
				let freeAtItem = freeKb();
				let inProgress: Item | undefined; // started, no result yet
				const {timedOut} = await runScript(t.file, ['run'], t.timeout, ([kind, a = '', b = '']) => {
					const item = byId.get(a);
					const name = item ? itemName(t, item) : a;
					if (kind === 'log') this.note(`    ${a}`);
					else if (kind === 'sudo') {
						this.sudo.push({task: t.title, command: a, warning: b});
						this.note(`    ! needs sudo, run yourself: ${a}  (${b})`);
					}
					else if (kind === 'start' && item) {
						this.current = {task: t, item};
						inProgress = item;
						freeAtItem = freeKb();
					} else if (kind === 'ok' && item) {
						this.freeNow = freeKb();
						Object.assign(item, {status: 'ok', freedKb: this.freeNow - freeAtItem});
						this.note(`    ✓ ${name} (${humanKb(item.kb)})`); // its free-space change is noise: other writes, snapshots
						feed();
					} else if (kind === 'err' && item) {
						Object.assign(item, {status: 'err', error: b});
						this.note(`    ! ${name}: ${b}`);
						feed();
					} else if (kind === 'skip' && item) {
						this.skip(t, item, b);
						feed();
					}
					this.onChange();
				}, child => {
					proc = child;
					feed();
				});
				if (timedOut) this.note(`    ! stopped: exceeded ${t.timeout} s`);
				if (inProgress?.status === 'pending') {
					const why = timedOut ? `the task exceeded ${t.timeout} s` : 'the task script ended';
					Object.assign(inProgress, {status: 'interrupted', error: `${why} during this item; it may be partly cleaned`});
					this.note(`    ! ${itemName(t, inProgress)}: interrupted, ${inProgress.error}`);
				}
			}
			// Without stop(), an item left pending means the script died or timed out.
			if (!this.stopping) for (const i of items) if (i.status === 'pending') Object.assign(i, {status: 'err', error: 'not run'});
			for (const i of items) if (i.status !== 'pending') i.selected = false;
			t.state = 'done';
			this.freeNow = freeKb();
			this.onChange();
		}
		this.current = null;
		const stopped = selected.filter(i => i.status === 'pending').length;
		if (this.stopping) this.note(`== stopped by the user, ${stopped} item${stopped === 1 ? '' : 's'} skipped ==`);
		const expected = sumKb(selected.filter(i => i.status === 'ok'));
		if (!this.dryRun && expected >= LOW_FREED_MIN_KB && this.freeNow - this.freeAtRun < expected / 2) {
			await new Promise(done => setTimeout(done, 2000)); // APFS frees space in the background
			this.freeNow = freeKb();
			const freed = this.freeNow - this.freeAtRun;
			if (freed < expected / 2) {
				this.notFreeKb = Math.max(0, expected - freed);
				this.why = explainLowFreed(snapshotsBefore(started), freed, swapAtRun);
				this.note(`== cleaned ~${humanKb(expected)}, free space ${signedKb(freed)}; possible causes: ==`);
				for (const line of this.why) this.note(`    • ${line}`);
			}
		}
		this.note(`== done, free ${humanKb(this.freeNow)} (${signedKb(this.freeNow - this.freeAtRun)}) ==`);
		this.runEnded = Date.now();
		this.running = false;
		try {
			this.reportFile = this.writeReport(origin, started, [...selected, ...skipped], plan);
			this.note(`report: ${this.reportFile}`);
			if (this.planFile) this.note(`plan ${this.planId}: ${this.planFile} (run it with: tmpura clean --plan ${this.planId})`);
			else if (this.dryRun) this.note('no plan: no item can be cleaned');
		} catch (e) {
			this.reportFile = '';
			this.note(`! report not saved: ${(e as Error).message}`);
		}
	}

	/** Nothing selected, so nothing runs: a scan-only report of what the scan found, scan errors and the analysis findings. */
	reportScan(origin: Origin) {
		Object.assign(this, {runLog: [], sudo: [], why: [], planFile: '', planId: '', stopping: false});
		this.freeAtRun = this.freeNow = freeKb();
		try {
			this.reportFile = this.writeReport(origin, new Date(), this.tasks.flatMap(t => t.items), '', true);
			this.note(`report (scan only, nothing cleaned): ${this.reportFile}`);
		} catch (e) {
			this.reportFile = '';
			this.note(`! report not saved: ${(e as Error).message}`);
		}
	}

	taskOf = (i: Item) => this.tasks.find(t => t.items.includes(i))!;
	/** taskOf for many items: one lookup table instead of a search per item. */
	owners() {
		const owner = new Map(this.tasks.flatMap(t => t.items.map(i => [i, t] as const)));
		return (i: Item) => owner.get(i)!;
	}

	/**
	 * Writes the run as a text and a JSON report with the same data (JSON.md): who, when, on what system,
	 * the summary, every item and the full log. A dry run also writes a plan of the items it would clean.
	 * scanOnly: nothing ran; items are what the scan found, and the analysis findings are added.
	 * Returns the text report's path.
	 */
	private writeReport(origin: Origin, started: Date, items: Item[], plan: string, scanOnly = false) {
		const pad = (n: number) => String(n).padStart(2, '0');
		const stamp = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
		const finished = new Date();
		const sys = systemInfo();
		const user = userInfo();
		const taskOf = this.owners();
		const ok = items.filter(i => i.status === 'ok');
		const failed = items.filter(i => i.status === 'err');
		const skipped = items.filter(i => i.status === 'skipped' || i.status === 'pending');
		const interrupted = items.filter(i => i.status === 'interrupted');
		const recommended = items.filter(i => i.recommended);
		const scanErrors = this.tasks.filter(t => t.error).map(t => ({task: t.id, title: t.title, error: t.error!}));
		const freed = this.freeNow - this.freeAtRun;

		mkdirSync(REPORT_DIR, {recursive: true});
		const base = stamp(started).replaceAll(/[-: ]/g, '').replace(/^(\d{8})/, '$1-');
		let id = '';
		// 'wx' fails if the file exists: two runs started in the same second get -2, -3, …
		for (let n = 1; !id; n++) {
			try {
				writeFileSync(join(REPORT_DIR, `tmpura-${n === 1 ? base : `${base}-${n}`}.txt`), '', {flag: 'wx'});
				id = n === 1 ? base : `${base}-${n}`;
			} catch (e) {
				if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
			}
		}
		const file = (ext: string) => join(REPORT_DIR, `tmpura-${id}.${ext}`);
		// A plan only when the dry run would clean something: a plan of nothing is an id that does nothing.
		const planFile = this.dryRun && !scanOnly && items.some(i => i.status === 'ok') ? file('plan.json') : '';

		const entries = items.map(i => {
			const t = taskOf(i);
			return {
				task: t.id,
				taskTitle: t.title,
				id: i.id,
				name: itemName(t, i),
				status: scanOnly ? 'found' : i.status === 'err' ? 'failed' : i.status === 'pending' ? 'skipped' : i.status,
				reason: scanOnly ? (i.inUse ? `in use by ${i.inUse}` : null) : i.status === 'pending' ? 'stopped by the user' : i.error ?? null,
				expectedKb: i.kb,
				freedKb: i.freedKb ?? null,
				recommended: i.recommended,
				manual: i.manual,
				refills: i.refills,
				includes: i.includes?.id ?? null,
				detail: i.detail,
				riskNote: t.riskNote,
			};
		});
		const report = {
			schema: SCHEMA,
			kind: 'report',
			id,
			tmpura: VERSION,
			started: started.toISOString(),
			finished: finished.toISOString(),
			user: {name: user.username, uid: user.uid},
			host: hostname(),
			system: sys,
			startedBy: origin,
			command: process.argv.slice(1),
			dryRun: this.dryRun,
			scanOnly,
			plan: {executed: plan || null, created: planFile ? {id, file: planFile} : null},
			update: this.update ?? null,
			summary: {
				items: items.length,
				expectedKb: sumKb(items),
				cleaned: {items: ok.length, expectedKb: sumKb(ok), refillsKb: refillKb(ok)},
				recommended: {items: recommended.length, expectedKb: sumKb(recommended)},
				failed: failed.length,
				skipped: skipped.length,
				interrupted: interrupted.length,
				stoppedByUser: this.stopping,
				free: {beforeKb: this.freeAtRun, afterKb: this.freeNow, freedKb: freed, notFreeKb: this.notFreeKb},
			},
			lowFreed: this.why,
			sudo: this.sudo,
			scanErrors,
			denied: this.denied,
			findings: scanOnly ? findingsJson(this.findings) : null,
			items: entries,
			log: this.runLog,
		};

		const byTask = this.tasks.filter(t => items.some(i => t.items.includes(i)));
		const word = {ok: this.dryRun ? 'would clean' : 'cleaned', failed: 'failed', skipped: 'skipped', interrupted: 'interrupted', found: 'found'} as Record<string, string>;
		const title = scanOnly ? 'tmpura scan report: nothing was selected, nothing cleaned' : 'tmpura cleanup report';
		const lines = [
			title,
			'='.repeat(title.length),
			`Started:     ${stamp(started)}`,
			`Finished:    ${stamp(finished)}`,
			`User:        ${user.username} (uid ${user.uid})`,
			`Host:        ${hostname()}`,
			`System:      ${sys.os}, ${sys.arch}, ${sys.cpu}, ${sys.ramGb} GB RAM`,
			`tmpura:      ${VERSION}${this.dryRun ? ', dry run (nothing deleted)' : ''}`,
			`Started by:  ${originText(origin)}`,
			`Command:     ${process.argv.slice(1).join(' ')}`,
			...(plan ? [`Plan:        executes plan ${plan}`] : []),
			...(planFile ? [`Plan:        ${id}, written to ${planFile}`, `             run it with: tmpura clean --plan ${id} (valid for ${PLAN_HOURS} hours)`] : []),
			...(this.dryRun && !scanOnly && !planFile ? ['Plan:        none: no item can be cleaned'] : []),
			...(this.update ? [`Update:      tmpura ${this.update} is available, run: tmpura upgrade`] : []),
			'',
			'Summary',
			'-------',
			...(scanOnly ? [
				`Found:       ${items.length} items, ~${humanKb(sumKb(items))}`,
				`Recommended: ${recommended.length} items, ~${humanKb(sumKb(recommended))}`,
				`Free space:  ${humanKb(this.freeNow)}`,
			] : [
				`Items:       ${items.length}, ~${humanKb(sumKb(items))}`,
				`${this.dryRun ? 'Would clean:' : 'Cleaned:    '} ${ok.length} items, ~${humanKb(sumKb(ok))}${refillKb(ok) ? ` (~${humanKb(refillKb(ok))} of it caches that fill up again with use)` : ''}`,
				`Failed:      ${failed.length}`,
				`Skipped:     ${skipped.length}${this.stopping ? ' (stopped by the user)' : ''}`,
				...(interrupted.length ? [`Interrupted: ${interrupted.length} (may be partly cleaned; running them again is safe)`] : []),
				`Free space:  ${humanKb(this.freeAtRun)} before, ${humanKb(this.freeNow)} after (${signedKb(freed)})`,
				...(this.notFreeKb !== null ? [`Not free yet: ~${humanKb(this.notFreeKb)}, cause not measured (possible causes below)`] : []),
			]),
			...(scanErrors.length ? ['', 'Scan errors', '-----------', ...scanErrors.map(e => `${e.title} [${e.task}]: ${e.error}`)] : []),
			...(this.denied.length ? ['', 'No access', '---------', ACCESS_HELP, ...this.denied] : []),
			...(scanOnly && this.findings.length ? ['', 'Analysis', '--------', ...blockLines(this.findings)] : []),
			...(this.why.length ? ['', 'Why less space may have come free', '---------------------------------', ...this.why.map(w => `- ${w}`)] : []),
			...(failed.length ? ['', 'Failures', '--------', ...failed.map(i => `${itemName(taskOf(i), i)}: ${i.error}`)] : []),
			...(this.sudo.length ? [
				'',
				'Needs sudo: run these yourself in a terminal',
				'--------------------------------------------',
				'tmpura does not ask for passwords. sudo runs the command as root: read it before you run it.',
				...this.sudo.flatMap(x => ['', `# ${x.task}`, `# Warning: ${x.warning}`, x.command]),
			] : []),
			'',
			'Items',
			'-----',
			...byTask.flatMap(t => [
				`${t.title} [${t.id}]${t.riskNote ? `, risk: ${t.riskNote}` : ''}`,
				...entries.filter(e => e.task === t.id).map(e =>
					`  ${word[e.status].padEnd(11)} ${humanKb(e.expectedKb).padStart(8)}  ${e.name}${e.reason ? `: ${e.reason}` : ''}${e.detail ? ` (${e.detail})` : ''}`),
			]),
			...(scanOnly ? [] : ['', 'Log', '---', ...this.runLog]),
			'',
		];

		if (planFile) {
			const expires = new Date(finished.getTime() + PLAN_HOURS * 3600 * 1000);
			const planItems = items.filter(i => i.status === 'ok').map(i => {
				const t = taskOf(i);
				return {task: t.id, id: i.id, name: itemName(t, i), expectedKb: i.kb, includes: i.includes?.id ?? null, recommended: i.recommended, manual: i.manual, detail: i.detail, riskNote: t.riskNote, inode: i.inode, mtime: i.mtime === null ? null : new Date(i.mtime).toISOString()};
			});
			// The code that will run the items: clean --plan refuses the plan when it changed.
			const tasks = Object.fromEntries([...new Set(planItems.map(i => i.task))].map(id => {
				const t = this.tasks.find(x => x.id === id)!;
				return [id, {file: t.file, sha256: taskHash(t.file)}];
			}));
			const data = {schema: SCHEMA, kind: 'plan', id, created: finished.toISOString(), expires: expires.toISOString(), user: user.username, host: hostname(), tmpura: VERSION, report: file('txt'), tasks, items: planItems};
			writeFileSync(planFile, `${JSON.stringify(data, null, 2)}\n`);
			this.planFile = planFile;
			this.planId = id;
		}
		writeFileSync(file('json'), `${JSON.stringify(report, null, 2)}\n`);
		writeFileSync(file('txt'), lines.join('\n'));
		return file('txt');
	}
}
