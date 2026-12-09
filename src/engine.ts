// Engine: loads tasks, scans their items and runs the selected ones. The script protocol is described
// in lib/task.sh and lib/analyze-darwin.sh. State is mutable; onChange is called after every change.

import {type ChildProcessWithoutNullStreams, spawn, spawnSync} from 'node:child_process';
import {appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statfsSync, writeFileSync} from 'node:fs';
import {arch, cpus, homedir, hostname, release, totalmem, userInfo} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';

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
	id: string; // path, package name, "@" (the task's command) or "@<name>" (an optional extra command)
	label: string; // shown instead of the id ('' = the id or the task's command)
	kb: number | null; // null = unknown size
	recommended: boolean;
	inUse: string; // name of the app that has it open, '' = free
	created: number | null; // ms, for paths only
	selected: boolean;
	status: 'pending' | 'ok' | 'err';
	error?: string;
}

export interface Task {
	id: string;
	file: string;
	title: string;
	section: Section;
	riskNote: string;
	command: string;
	timeout: number;
	state: 'waiting' | 'scanning' | 'ready' | 'empty' | 'error' | 'running' | 'done';
	notes: string[];
	items: Item[];
	error?: string;
}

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
export const CONFIG = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'tmpura');
const SCAN_TIMEOUT = 120;
const SCAN_CONCURRENCY = 4;
const LOG_DIR = process.platform === 'darwin' ? join(homedir(), 'Library/Logs/tmpura') : join(CONFIG, 'logs');
/** Where things live, for --help (users and agents writing their own tasks look here). */
export const PATHS = {userTasks: join(CONFIG, 'tasks'), guide: join(ROOT, 'TASKS.md'), lib: LIB, builtInTasks: join(ROOT, 'tasks'), logs: LOG_DIR};

export const freeKb = () => {
	const s = statfsSync(homedir());
	return Math.floor((s.bavail * s.bsize) / 1024);
};

/** An optional extra command of a task ("also: …"): never selected with its task, only on its own. */
export const isOption = (i: Item) => i.id.startsWith('@') && i.id !== '@';
export const itemName = (t: Task, i: Item) => i.label || (i.id === '@' ? t.command || t.title : i.id);
export const signedKb = (kb: number) => (kb < 0 ? `−${humanKb(-kb)}` : `+${humanKb(kb)}`);

export const humanKb = (kb: number | null) => {
	if (kb === null) return '?';
	if (kb >= 1048576) return `${(kb / 1048576).toFixed(1)} GB`;
	if (kb >= 1024) return `${Math.floor(kb / 1024)} MB`;
	return `${kb} kB`;
};

// Task variables (lib/task.sh) must come from the task file only: an exported RECOMMENDED=yes would mark
// any task recommended, and Windows sets OS for every process.
const TASK_VARS = ['TITLE', 'SECTION', 'RECOMMENDED', 'RISK_NOTE', 'COMMAND', 'OS', 'BLOCKED_BY', 'BLOCKED_NAME', 'TIMEOUT'];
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
function runScript(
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

async function inPool<T>(list: T[], size: number, fn: (x: T) => Promise<void>) {
	const queue = [...list];
	await Promise.all(Array.from({length: size}, async () => {
		for (let x = queue.shift(); x !== undefined; x = queue.shift()) await fn(x);
	}));
}

const createdAt = (id: string) => {
	if (!id.startsWith('/')) return null;
	try {
		const s = lstatSync(id);
		return s.birthtimeMs || s.mtimeMs;
	} catch {
		return null;
	}
};

const LOW_FREED_MIN_KB = 50 * 1024; // below this, a gap between expected and measured is noise

/** Swap in use (macOS), null elsewhere. Swap files live on the same disk, so growing swap eats free space. */
function swapUsedKb() {
	if (process.platform !== 'darwin') return null;
	const used = /used = ([\d.]+)M/.exec(spawnSync('sysctl', ['-n', 'vm.swapusage']).stdout?.toString() ?? '');
	return used ? Math.round(Number(used[1]) * 1024) : null;
}

/** Likely reasons why deleting items freed less disk space than their size. */
function explainLowFreed(started: Date, freed: number, swapAtRun: number | null) {
	const why: string[] = [];
	if (process.platform === 'darwin') {
		const snapshots = spawnSync('tmutil', ['listlocalsnapshots', '/']).stdout?.toString().match(/com\.apple\.TimeMachine\.\d{4}-\d\d-\d\d-\d{6}/g) ?? [];
		const newest = snapshots.map(s => s.slice(-17)).sort().at(-1);
		if (newest) {
			const [, y, mo, d, h, mi] = /(\d{4})-(\d\d)-(\d\d)-(\d\d)(\d\d)/.exec(newest)!;
			if (new Date(+y, +mo - 1, +d, +h, +mi) < started)
				why.push(`${snapshots.length} Time Machine local snapshots (newest ${h}:${mi}) still hold the deleted files: the space returns as they expire, within 24 h. To free it now, run "Time Machine: thin local snapshots".`);
		}
	}
	const swapNow = swapUsedKb();
	if (swapAtRun !== null && swapNow !== null && swapNow - swapAtRun > 100 * 1024)
		why.push(`Swap grew by ${humanKb(swapNow - swapAtRun)} during the run; swap files take space on the same disk. Quitting memory-heavy apps shrinks it (see Analysis).`);
	if (freed < -10 * 1024) why.push(`Free space went down by ${humanKb(-freed)} during the run: other apps (or swap) wrote more than was deleted.`);
	if (!why.length)
		why.push('No specific cause found: other apps may have written to the disk meanwhile, or files shared with copies (APFS clones, hard links) free less than their size. Check the free space again in a minute.');
	return why;
}

export class Engine {
	tasks: Task[] = [];
	blocks: Block[] = [];
	analyzing = false;
	freeBefore = freeKb();
	freeNow = this.freeBefore;
	freeAtRun = this.freeBefore; // free space when the last run started
	current: {task: Task; item?: Item} | null = null; // what the run works on now
	stopping = false; // stop() was called: finish the current item, skip the rest
	runLog: string[] = []; // every line of the last run
	reportFile = ''; // report of the last run
	sudo: {task: string; command: string; warning: string}[] = []; // commands of the last run that need root
	why: string[] = []; // reasons the last run freed less than expected
	runStarted = 0; // ms
	runEnded = 0;
	log: string[] = []; // last lines, for display
	running = false; // a run is in progress
	update?: string; // newer tmpura version, if one is known (see update.ts)
	private logFile: string | null;

	constructor(
		private onChange: () => void,
		readonly dryRun = false,
		private onLog?: (line: string) => void,
	) {
		this.logFile = dryRun ? null : join(LOG_DIR, `${new Date().toISOString().slice(0, 10)}.log`);
		if (this.logFile) mkdirSync(LOG_DIR, {recursive: true});
	}

	note(line: string) {
		this.log = [...this.log.slice(-49), line];
		if (this.running) this.runLog.push(line);
		this.onLog?.(line);
		if (this.logFile) appendFileSync(this.logFile, `${new Date().toTimeString().slice(0, 8)} ${line}\n`);
		this.onChange();
	}

	/** Built-in tasks plus the user's own from ~/.config/tmpura/tasks; a user task replaces a built-in one of the same name. */
	async load() {
		const files = new Map<string, string>();
		for (const dir of [join(ROOT, 'tasks'), join(CONFIG, 'tasks')]) {
			if (!existsSync(dir)) continue;
			for (const f of readdirSync(dir).filter(f => f.endsWith('.sh'))) files.set(f.slice(0, -3), join(dir, f));
		}
		const tasks = await Promise.all([...files].map(async ([id, file]) => {
			const meta: Record<string, string> = {};
			await runScript(file, ['meta'], 10, ([k, v = '']) => (meta[k] = v));
			if (meta.os && !meta.os.split(' ').includes(process.platform)) return null;
			return {
				id,
				file,
				title: meta.title || id,
				section: (meta.section in SECTIONS ? meta.section : 'caches') as Section,
				riskNote: meta.riskNote ?? '',
				command: meta.command ?? '',
				timeout: Number(meta.timeout) || 900,
				state: 'waiting',
				notes: [],
				items: [],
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
		for (const t of this.tasks) Object.assign(t, {state: 'waiting', items: [], notes: [], error: undefined});
		this.blocks = [];
		this.freeNow = freeKb();
		this.onChange();
	}

	async scan() {
		this.note(`== scan (free ${humanKb(this.freeNow)}) ==`);
		await inPool(this.tasks, SCAN_CONCURRENCY, t => this.scanTask(t));
	}

	private async scanTask(t: Task) {
		t.state = 'scanning';
		this.onChange();
		const {code, stderr, timedOut} = await runScript(t.file, ['scan'], SCAN_TIMEOUT, ([kind, kb = '', rec = '', id = '', inUse = '', label = '']) => {
			if (kind === 'item') {
				t.items.push({
					id,
					label,
					kb: kb === '-' ? null : Number(kb),
					recommended: rec === 'yes',
					inUse,
					created: createdAt(id),
					selected: false,
					status: 'pending',
				});
			} else if (kind === 'note') t.notes.push(kb);
		});
		t.items.sort((a, b) => (b.kb ?? 0) - (a.kb ?? 0));
		if (timedOut || code !== 0) {
			t.state = 'error';
			t.error = timedOut ? `scan exceeded ${SCAN_TIMEOUT} s` : stderr || `exit code ${code}`;
		} else t.state = t.items.length ? 'ready' : 'empty';
		this.onChange();
	}

	async analyze() {
		const file = join(LIB, `analyze-${process.platform}.sh`);
		if (!existsSync(file)) return;
		this.analyzing = true;
		this.onChange();
		await runScript(file, [], 300, ([kind, a = '', b = '', ...rest]) => {
			const block = this.blocks.at(-1);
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
		this.analyzing = false;
		this.onChange();
	}

	selectable = (i: Item) => !i.inUse && i.status === 'pending';

	/** Selects every free item up to the level, deselects the rest. */
	select(level: Level) {
		for (const t of this.tasks)
			// Items of a failed scan can still be selected by hand, never by a level.
			for (const i of t.items) i.selected = this.selectable(i) && t.state !== 'error' && (level === 'all' || (level === 'recommended' && i.recommended));
		this.onChange();
	}

	selected() {
		return this.tasks.flatMap(t => t.items.filter(i => i.selected && this.selectable(i)));
	}

	/** Ends the run after the current item. Skipped items stay pending and selected. */
	stop() {
		this.stopping = true;
		this.onChange();
	}

	/**
	 * Runs the selected items task by task. A failed item does not stop the others. Items go to the task
	 * script one by one, so stop() can end the input after the current one.
	 */
	async run(mode: string) {
		const selected = this.selected();
		const started = new Date();
		this.freeAtRun = this.freeNow = freeKb();
		this.runLog = [];
		this.sudo = [];
		this.why = [];
		this.runStarted = started.getTime();
		const swapAtRun = swapUsedKb();
		this.running = true;
		this.stopping = false;
		this.note(`== cleanup${this.dryRun ? ' (dry run)' : ''} ==`);
		for (const t of this.tasks) {
			const items = t.items.filter(i => i.selected && this.selectable(i));
			if (!items.length || this.stopping) continue;
			t.state = 'running';
			this.current = {task: t};
			this.note(`→ ${t.title} (${items.length} item${items.length === 1 ? '' : 's'}, ~${humanKb(items.reduce((s, i) => s + (i.kb ?? 0), 0))})`);
			if (this.dryRun) {
				for (const i of items) {
					if (this.stopping) break;
					i.status = 'ok';
					this.note(`    (dry run) ${itemName(t, i)} (${humanKb(i.kb)})`);
				}
			} else {
				const byId = new Map(items.map(i => [i.id, i]));
				const queue = [...items];
				let proc: ChildProcessWithoutNullStreams;
				const feed = () => {
					if (proc.stdin.writableEnded) return;
					const next = this.stopping ? undefined : queue.shift();
					if (next) proc.stdin.write(`${next.id}\0`);
					else proc.stdin.end();
				};
				let freeAtItem = freeKb();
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
						freeAtItem = freeKb();
					} else if (kind === 'ok' && item) {
						item.status = 'ok';
						this.freeNow = freeKb();
						this.note(`    ✓ ${name} (expected ${humanKb(item.kb)}, free space ${signedKb(this.freeNow - freeAtItem)})`);
						feed();
					} else if (kind === 'err' && item) {
						Object.assign(item, {status: 'err', error: b});
						this.note(`    ! ${name}: ${b}`);
						feed();
					}
					this.onChange();
				}, child => {
					proc = child;
					feed();
				});
				if (timedOut) this.note(`    ! stopped: exceeded ${t.timeout} s`);
			}
			// Without stop(), an item left pending means the script died or timed out.
			if (!this.stopping) for (const i of items) if (i.status === 'pending') Object.assign(i, {status: 'err', error: 'not run'});
			for (const i of items) if (i.status !== 'pending') i.selected = false;
			t.state = 'done';
			this.freeNow = freeKb();
			this.onChange();
		}
		this.current = null;
		const skipped = selected.filter(i => i.status === 'pending').length;
		if (this.stopping) this.note(`== stopped by the user, ${skipped} item${skipped === 1 ? '' : 's'} skipped ==`);
		const expected = selected.filter(i => i.status === 'ok').reduce((s, i) => s + (i.kb ?? 0), 0);
		if (!this.dryRun && expected >= LOW_FREED_MIN_KB && this.freeNow - this.freeAtRun < expected / 2) {
			await new Promise(done => setTimeout(done, 2000)); // APFS frees space in the background
			this.freeNow = freeKb();
			if (this.freeNow - this.freeAtRun < expected / 2) {
				this.why = explainLowFreed(started, this.freeNow - this.freeAtRun, swapAtRun);
				this.note(`== freed ${signedKb(this.freeNow - this.freeAtRun)} of ~${humanKb(expected)} expected; why: ==`);
				for (const line of this.why) this.note(`    • ${line}`);
			}
		}
		this.note(`== done, free ${humanKb(this.freeNow)} (freed ${humanKb(Math.max(0, this.freeNow - this.freeAtRun))}) ==`);
		this.runEnded = Date.now();
		this.running = false;
		try {
			this.reportFile = this.writeReport(mode, started, selected);
			this.note(`report: ${this.reportFile}`);
		} catch (e) {
			this.reportFile = '';
			this.note(`! report not saved: ${(e as Error).message}`);
		}
	}

	/** Writes the run as a text report: who, when, on what system, then the summary and the full log. */
	private writeReport(mode: string, started: Date, selected: Item[]) {
		const pad = (n: number) => String(n).padStart(2, '0');
		const stamp = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
		const os = process.platform === 'darwin'
			? `macOS ${spawnSync('sw_vers', ['-productVersion']).stdout?.toString().trim()} (Darwin ${release()})`
			: `${process.platform} ${release()}`;
		const user = userInfo();
		const kb = (list: Item[]) => humanKb(list.reduce((s, i) => s + (i.kb ?? 0), 0));
		const ok = selected.filter(i => i.status === 'ok');
		const failed = selected.filter(i => i.status === 'err');
		const skipped = selected.filter(i => i.status === 'pending');
		const lines = [
			'tmpura cleanup report',
			'=====================',
			`Started:     ${stamp(started)}`,
			`Finished:    ${stamp(new Date())}`,
			`User:        ${user.username} (uid ${user.uid})`,
			`Host:        ${hostname()}`,
			`System:      ${os}, ${arch()}, ${cpus()[0]?.model ?? '?'}, ${Math.round(totalmem() / 2 ** 30)} GB RAM`,
			`tmpura:      ${VERSION}, ${mode}${this.dryRun ? ', dry run (nothing deleted)' : ''}`,
			`Command:     ${process.argv.slice(1).join(' ')}`,
			...(this.update ? [`Update:      tmpura ${this.update} is available, run: tmpura upgrade`] : []),
			'',
			'Summary',
			'-------',
			`Selected:    ${selected.length} items, ~${kb(selected)} expected`,
			`${this.dryRun ? 'Would clean:' : 'Cleaned:    '} ${ok.length} items, ~${kb(ok)} expected`,
			`Failed:      ${failed.length}`,
			`Skipped:     ${skipped.length}${this.stopping ? ' (stopped by the user)' : ''}`,
			`Free space:  ${humanKb(this.freeAtRun)} before, ${humanKb(this.freeNow)} after (freed ${humanKb(Math.max(0, this.freeNow - this.freeAtRun))} measured)`,
			...(this.why.length ? ['', 'Why less space was freed than expected', '--------------------------------------', ...this.why.map(w => `- ${w}`)] : []),
			...(failed.length ? ['', 'Failures', '--------', ...failed.map(i => {
				const t = this.tasks.find(t => t.items.includes(i))!;
				return `${itemName(t, i)}: ${i.error}`;
			})] : []),
			...(this.sudo.length ? [
				'',
				'Needs sudo: run these yourself in a terminal',
				'--------------------------------------------',
				'tmpura does not ask for passwords. sudo runs the command as root: read it before you run it.',
				...this.sudo.flatMap(x => ['', `# ${x.task}`, `# Warning: ${x.warning}`, x.command]),
			] : []),
			'',
			'Log',
			'---',
			...this.runLog,
			'',
		];
		const dir = join(LOG_DIR, 'reports');
		mkdirSync(dir, {recursive: true});
		const base = join(dir, `tmpura-${stamp(started).replaceAll(/[-: ]/g, '').replace(/^(\d{8})/, '$1-')}`);
		// 'wx' fails if the file exists: two runs started in the same second get -2, -3, …
		for (let n = 1; ; n++) {
			const file = n === 1 ? `${base}.txt` : `${base}-${n}.txt`;
			try {
				writeFileSync(file, lines.join('\n'), {flag: 'wx'});
				return file;
			} catch (e) {
				if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
			}
		}
	}
}
