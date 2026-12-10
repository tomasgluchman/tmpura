// Test cases. Each case stages its own copy of tmpura in a temporary folder: src/, package.json,
// tsconfig.json and the real lib/task.sh, with fixture tasks and a fixture analyzer instead of the built-in
// ones (tmpura finds them through ROOT, the folder above src/). The copy runs in child processes with
// their own HOME, XDG_CONFIG_HOME and TMPDIR, against this repo's installed dependencies. guard.mjs,
// preloaded into every child, refuses to start if any path tmpura uses points outside the case folder.
//
// Case folder:
//   home/                 HOME; home/.config is XDG_CONFIG_HOME, home/Library/Logs/tmpura the logs and reports
//   home/work/<task>/     the inputs a fixture task lists as items
//   pkg/                  the staged package
//   moved/<task>/         where fixture tasks move cleaned items (they never delete)
//   calls/                what the fixture tasks were called with: <task>.modes (meta, scan, run),
//                         <task>.items (run_item calls), pgids (process groups of every script)
//   marks/                start-<name>: an item whose name starts with "slow" has started
//   kept/, outside/       originals kept alive by a test; targets outside HOME
//   tmp/                  TMPDIR

import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';

const REPO = join(import.meta.dirname, '../..');
const TSX = import.meta.resolve('tsx');
const GUARD = join(import.meta.dirname, 'guard.mjs');
export const ENGINE_CHILD = join(import.meta.dirname, 'engine-child.mjs');
export const MARK = '# tmpura test fixture'; // first line of every fixture script (guard.mjs checks it)

const q = s => `'${String(s).replaceAll("'", `'\\''`)}'`; // bash single quotes

/** Analysis findings the fixture analyzer prints (lib/analyze-darwin.sh protocol). */
export const FINDING = {
	level: 'warn',
	title: 'Fixture finding',
	text: ['A known finding from the fixture analyzer.'],
	command: 'echo fixture',
	bars: [{caption: 'of 2.0 GB', segments: [{label: 'used', kb: 1048576, color: 'red'}, {label: 'free', kb: 1048576, color: 'none'}]}],
	rows: [{label: '1.0 GB  ~/fixture', value: '/fixture/path', kind: 'path'}],
};

/** Creates a case for test t; it is torn down after the test, also after a failed assertion. */
export function makeCase(t) {
	const c = new Case();
	t.after(() => c.teardown());
	return c;
}

class Case {
	dir = realpathSync(mkdtempSync(join(tmpdir(), 'tmpura-test-'))); // canonical: lsof prints /private/var, not /var
	home = join(this.dir, 'home');
	pkg = join(this.dir, 'pkg');
	reports = join(this.home, 'Library/Logs/tmpura/reports');
	logs = join(this.home, 'Library/Logs/tmpura');
	kept = join(this.dir, 'kept');
	outside = join(this.dir, 'outside');
	procs = new Set();
	env = {
		PATH: process.env.PATH,
		HOME: this.home,
		XDG_CONFIG_HOME: join(this.home, '.config'),
		TMPDIR: join(this.dir, 'tmp'),
		TMPURA_NO_UPDATE_CHECK: '1',
		TMPURA_TEST_CASE: this.dir,
		TMPURA_TEST_PKG: this.pkg,
	};

	constructor() {
		for (const d of ['home/work', 'home/.config/tmpura/tasks', 'pkg/lib', 'pkg/tasks', 'moved', 'calls', 'marks', 'kept', 'outside', 'tmp'])
			mkdirSync(join(this.dir, d), {recursive: true});
		cpSync(join(REPO, 'src'), join(this.pkg, 'src'), {recursive: true});
		for (const f of ['package.json', 'tsconfig.json', 'lib/task.sh']) cpSync(join(REPO, f), join(this.pkg, f));
		symlinkSync(join(REPO, 'node_modules'), join(this.pkg, 'node_modules'));
		const {title, text, command, bars, rows} = FINDING;
		const bar = bars[0];
		writeFileSync(join(this.pkg, `lib/analyze-${process.platform}.sh`), [
			MARK,
			`printf 'block\\t%s\\t%s\\n' ${q(FINDING.level)} ${q(title)}`,
			`printf 'text\\t%s\\n' ${q(text[0])}`,
			`printf 'cmd\\t%s\\n' ${q(command)}`,
			`printf 'row\\t%s\\t%s\\n' ${q(`  ${rows[0].label}`)} ${q(rows[0].value)}`,
			`printf 'bar\\t%s${'\\t%s\\t%s\\t%s'.repeat(bar.segments.length)}\\n' ${q(bar.caption)} ${bar.segments.map(s => `${q(s.label)} ${s.kb} ${q(s.color)}`).join(' ')}`,
			'',
		].join('\n'));
	}

	inputs = task => join(this.home, 'work', task);
	moved = task => join(this.dir, 'moved', task);
	token = () => `tmpura-test-holder-${Math.random().toString(36).slice(2)}`;

	/**
	 * Writes a fixture task. By default it lists the files in home/work/<id> with `sized`, and its run_item
	 * accepts only those files: it records the call and moves the file to moved/<id>. A name starting with
	 * "fail" fails, one starting with "slow" marks its start and hangs. runItem: false keeps task.sh's
	 * default (safe_rm). user: true puts it in the user's tasks folder instead of the staged package.
	 */
	task(id, {title = `Fixture ${id}`, recommended = true, blockedBy = '', blockedName = '', timeout = 60, scan = 'children "$IN" | sized', runItem = true, user = false} = {}) {
		mkdirSync(this.inputs(id), {recursive: true});
		mkdirSync(this.moved(id), {recursive: true});
		const lines = [
			MARK,
			`printf '%s\\n' "$$" >>${q(join(this.dir, 'calls/pgids'))}`,
			`printf '%s\\n' "\${1:-}" >>${q(join(this.dir, `calls/${id}.modes`))}`,
			`TITLE=${q(title)}`,
			`RECOMMENDED=${recommended ? 'yes' : 'no'}`,
			`BLOCKED_BY=${q(blockedBy)}`,
			`BLOCKED_NAME=${q(blockedName)}`,
			`TIMEOUT=${timeout}`,
			`IN=${q(this.inputs(id))}`,
			`scan() { ${scan}; }`,
			...(runItem ? [
				'run_item() {',
				`  printf '%s\\n' "$1" >>${q(join(this.dir, `calls/${id}.items`))}`,
				'  [ "${1%/*}" = "$IN" ] || { echo "fixture: not one of its inputs: $1"; return 1; }',
				'  case "${1##*/}" in',
				'    fail*) echo "fixture failure"; return 1 ;;',
				`    slow*) printf '%s\\n' "$$" >${q(join(this.dir, 'marks'))}/"start-\${1##*/}"; sleep 60 ;;`,
				'  esac',
				`  mv -- "$1" ${q(this.moved(id))}/`,
				'}',
			] : []),
			'source "$TMPURA_LIB/task.sh"',
			'',
		];
		writeFileSync(join(user ? join(this.home, '.config/tmpura/tasks') : join(this.pkg, 'tasks'), `${id}.sh`), lines.join('\n'));
	}

	/** A file in the task's inputs, kb kB in size; its content starts with its name. */
	input(task, name, kb = 4) {
		const file = join(this.inputs(task), name);
		writeFileSync(file, name.padEnd(kb * 1024, '.'));
		return file;
	}

	/** Calls of the task script ("meta", "scan", "run") and of its run_item. */
	modes = task => lines(join(this.dir, `calls/${task}.modes`));
	calls = task => lines(join(this.dir, `calls/${task}.items`));
	pgids = () => lines(join(this.dir, 'calls/pgids')).map(Number);
	started = name => existsSync(join(this.dir, 'marks', `start-${name}`));

	/** Starts a Node child with tsx and the guard. Returns its output so far, done (after close) and waitFor. */
	start(script, args = [], {input = '', keepStdin = false} = {}) {
		const child = spawn(process.execPath, ['--import', TSX, '--import', GUARD, script, ...args], {cwd: this.pkg, env: this.env});
		this.procs.add(child);
		const run = {child, stdout: '', stderr: ''};
		const waiters = [];
		const check = () => {
			for (const w of [...waiters]) if (w.re.test(run.stdout) || w.re.test(run.stderr)) waiters.splice(waiters.indexOf(w), 1), w.resolve();
		};
		child.stdout.setEncoding('utf8').on('data', d => (run.stdout += d, check()));
		child.stderr.setEncoding('utf8').on('data', d => (run.stderr += d, check()));
		run.done = new Promise(resolve => child.on('close', (code, signal) => {
			this.procs.delete(child);
			for (const w of waiters) w.reject(new Error(`exited (${code ?? signal}) before ${w.re}\n${run.stderr}`));
			resolve({code, signal, stdout: run.stdout, stderr: run.stderr});
		}));
		run.waitFor = re => new Promise((resolve, reject) => (waiters.push({re, resolve, reject}), check()));
		if (!keepStdin) child.stdin.end(input);
		return run;
	}

	/** Runs the staged tmpura (src/main.tsx) to the end. */
	tmpura(args, opts) {
		return this.start(join(this.pkg, 'src/main.tsx'), args, opts).done;
	}

	/**
	 * Drives an Engine in a child (engine-child.mjs): event('scanned') gives the scanned items; after the test
	 * changed files, send({select: [ids]}) runs them and event('done') gives the result and the report.
	 */
	engine(config) {
		const run = this.start(ENGINE_CHILD, [JSON.stringify(config)], {keepStdin: true});
		return {
			run,
			send: data => run.child.stdin.end(`${JSON.stringify(data)}\n`),
			event: async name => {
				await run.waitFor(new RegExp(`"event":"${name}"`));
				return run.stdout.split('\n').filter(Boolean).map(l => JSON.parse(l)).find(e => e.event === name);
			},
		};
	}

	/** A process with token in its command line that keeps file open (for BLOCKED_BY = token). */
	async hold(file, token) {
		const child = spawn(process.execPath, ['-e', "require('fs').openSync(process.argv[2], 'r'); console.log('ready'); setInterval(() => {}, 1e6)", token, file]);
		this.procs.add(child);
		child.on('close', () => this.procs.delete(child));
		await new Promise((resolve, reject) => {
			child.stdout.on('data', resolve);
			child.on('error', reject);
		});
		return child;
	}

	/** Runs a fixture task script directly with bash: `<task> scan` or `<task> run` with NUL-separated ids. */
	bash(task, mode, {ids = [], path = this.env.PATH} = {}) {
		const child = spawn('bash', [join(this.pkg, 'tasks', `${task}.sh`), mode], {detached: true, env: {...this.env, PATH: path, TMPURA_LIB: join(this.pkg, 'lib')}});
		this.procs.add(child);
		let out = '';
		child.stdout.setEncoding('utf8').on('data', d => (out += d));
		child.stdin.end(ids.map(id => `${id}\0`).join(''));
		return new Promise(resolve => child.on('close', code => (this.procs.delete(child), resolve({code, lines: out.split('\n').filter(Boolean).map(l => l.split('\t'))}))));
	}

	/** True once no process is left in the process groups of the fixture scripts (polls for a while). */
	async noFixtureProcesses() {
		for (let n = 0; n < 30; n++) {
			if (this.pgids().every(pgid => !alive(pgid))) return true;
			await sleep(100);
		}
		return false;
	}

	teardown() {
		for (const p of this.procs) p.kill('SIGKILL');
		for (const pgid of this.pgids()) {
			try {
				process.kill(-pgid, 'SIGKILL');
			} catch {}
		}
		rmSync(this.dir, {recursive: true, force: true});
	}
}

const lines = file => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : []);

const alive = pgid => {
	try {
		process.kill(-pgid, 0);
		return true;
	} catch {
		return false;
	}
};

/** The report path a headless run prints ("report: …" or "report (scan only, …): …"). */
export const reportPath = output => /^report[^:\n]*: (\/.+\.txt)$/m.exec(output)?.[1];

/**
 * Reads a report pair and checks that the text and the JSON report agree on every item's outcome and
 * reason and on the counts. Returns the JSON report.
 */
export function reportPair(txtFile) {
	const txt = readFileSync(txtFile, 'utf8');
	const json = JSON.parse(readFileSync(txtFile.replace(/\.txt$/, '.json'), 'utf8'));
	const word = {ok: json.dryRun ? 'would clean' : 'cleaned', failed: 'failed', skipped: 'skipped', interrupted: 'interrupted', found: 'found'};
	const section = txt.split('\nItems\n-----\n')[1].split('\n\n')[0];
	const fromTxt = section.split('\n').filter(l => l.startsWith('  ')).map(l => {
		const m = /^ {2}(would clean|cleaned|failed|skipped|interrupted|found) +(?:\?|[\d.]+ [kMG]B) {2}(.*)$/.exec(l);
		assert.ok(m, `item line: ${l}`);
		const [name, ...reason] = m[2].split(': ');
		return {status: m[1], name, reason: reason.join(': ') || null};
	});
	const fromJson = json.items.map(i => ({status: word[i.status], name: i.name, reason: i.reason}));
	const order = (a, b) => a.name.localeCompare(b.name);
	assert.deepEqual(fromTxt.sort(order), fromJson.sort(order));
	const count = label => Number(new RegExp(`^${label}: +(\\d+)`, 'm').exec(txt)?.[1] ?? 0);
	const s = json.summary;
	if (json.scanOnly) assert.equal(count('Found'), s.items);
	else {
		assert.equal(count('Items'), s.items);
		assert.equal(count(json.dryRun ? 'Would clean' : 'Cleaned'), s.cleaned.items);
		assert.equal(count('Failed'), s.failed);
		assert.equal(count('Skipped'), s.skipped);
		assert.equal(count('Interrupted'), s.interrupted);
	}
	return json;
}

/** Item outcomes of a JSON report or an engine-child result, by item id: [status, reason]. */
export const outcomes = items => Object.fromEntries(items.map(i => [i.id, [i.status, i.reason ?? i.error ?? null]]));

/** Waits until check() is true, up to ms. */
export async function until(check, ms = 10000) {
	for (const end = Date.now() + ms; !check(); await sleep(50)) if (Date.now() > end) throw new Error(`timed out waiting for ${check}`);
}
