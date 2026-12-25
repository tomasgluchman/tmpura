// Test cases. Each case stages its own copy of tmpura in a temporary folder: src/, package.json,
// tsconfig.json and the real lib/task.sh, with fixture tasks and a fixture analyzer instead of the built-in
// ones (tmpura finds them through ROOT, the folder above src/). The copy runs in child processes with
// their own HOME, XDG_CONFIG_HOME and TMPDIR, against this repo's installed dependencies. guard.mjs,
// preloaded into every child, refuses to start if any path tmpura uses leads outside the case folder.
//
// Case folder:
//   home/                 HOME; home/.config is XDG_CONFIG_HOME, home/Library/Logs/tmpura the logs and reports
//   home/work/<task>/     the inputs a fixture task lists as items
//   pkg/                  the staged package
//   bin/                  first on PATH: a getconf that knows no macOS temp folder, so safe_rm has no
//                         second place to delete in (Chrome's copies, outside HOME), and an lsof that
//                         finds no deleted files held open
//   moved/<task>/         where fixture tasks move cleaned items (they never delete)
//   calls/                what the fixture tasks were called with: <task>.modes (meta, scan, run) and
//                         <task>.items (run_item calls)
//   marks/                start-<name>: an item whose name starts with "slow" has started; it waits
//                         until release(name) writes release-<name>
//   kept/, outside/       originals kept alive by a test; targets outside HOME
//   tmp/                  TMPDIR

import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';

const REPO = join(import.meta.dirname, '../..');
const TSX = import.meta.resolve('tsx');
const GUARD = join(import.meta.dirname, 'guard.mjs');
export const ENGINE_CHILD = join(import.meta.dirname, 'engine-child.mjs');
export const MARK = '# tmpura test fixture'; // first line of every fixture script (guard.mjs checks it)

export const q = s => `'${String(s).replaceAll("'", `'\\''`)}'`; // bash single quotes

/** Analysis findings the fixture analyzer prints (lib/analyze-darwin.sh protocol). */
export const FINDING = {
	level: 'warn',
	title: 'Fixture finding',
	text: ['A known finding from the fixture analyzer.'],
	command: 'echo fixture',
	bars: [{caption: 'of 2.0 GB', segments: [{label: 'used', kb: 1048576, color: 'red'}, {label: 'free', kb: 1048576, color: 'none'}]}],
	rows: [{label: '1.0 GB  ~/fixture', value: '/fixture/path', kind: 'path'}],
};

/** A temporary folder for test t, removed after it. Canonical: lsof prints /private/var, not /var. */
export function tempDir(t) {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), 'tmpura-test-')));
	t.after(() => rmSync(dir, {recursive: true, force: true}));
	return dir;
}

/** Creates a case for test t; it is torn down after the test, also after a failed assertion. */
export function makeCase(t) {
	const c = new Case(tempDir(t));
	t.after(() => c.teardown()); // runs before tempDir's removal (after hooks run in reverse)
	return c;
}

class Case {
	procs = new Set();

	constructor(dir) {
		this.dir = dir;
		this.home = join(dir, 'home');
		this.pkg = join(dir, 'pkg');
		this.logs = join(this.home, 'Library/Logs/tmpura');
		this.reports = join(this.logs, 'reports');
		this.kept = join(dir, 'kept');
		this.outside = join(dir, 'outside');
		this.bin = join(dir, 'bin');
		this.env = {
			PATH: `${this.bin}:${process.env.PATH}`,
			HOME: this.home,
			XDG_CONFIG_HOME: join(this.home, '.config'),
			TMPDIR: join(dir, 'tmp'),
			TMPURA_NO_UPDATE_CHECK: '1',
			TMPURA_TEST_CASE: dir,
			TMPURA_TEST_PKG: this.pkg,
		};
		for (const d of ['home/work', 'home/.config/tmpura/tasks', 'pkg/lib', 'pkg/tasks', 'bin', 'moved', 'calls', 'marks', 'kept', 'outside', 'tmp'])
			mkdirSync(join(dir, d), {recursive: true});
		this.stub('getconf', 'exit 1');
		// No deleted files held open by this machine's apps (restart advice); everything else goes to the real lsof.
		this.stub('lsof', 'case " $* " in *" +L1 "*) exit 1 ;; esac; PATH=/usr/sbin:/usr/bin exec lsof "$@"');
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

	/** A command in bin/, which comes first on PATH. */
	stub(name, body) {
		writeFileSync(join(this.bin, name), `#!/bin/bash\n${body}\n`);
		chmodSync(join(this.bin, name), 0o755);
	}

	/**
	 * Writes a fixture task. By default it lists the files in home/work/<id> with `sized`, and its run_item
	 * accepts only those files: it records the call and moves the file to moved/<id>. A name starting with
	 * "fail" fails; one starting with "slow" marks its start and waits for release(name). runItem: false
	 * keeps task.sh's default (safe_rm). runCmd: the body of run_cmd, for an item_cmd item ("@"). user: true
	 * puts it in the user's tasks folder instead of the staged package.
	 */
	task(id, {title = `Fixture ${id}`, recommended = true, blockedBy = '', blockedName = '', blockedAll = false, timeout = 60, scan = 'children "$IN" | sized', runItem = true, runCmd = '', user = false} = {}) {
		mkdirSync(this.inputs(id), {recursive: true});
		mkdirSync(this.moved(id), {recursive: true});
		const marks = q(join(this.dir, 'marks'));
		const lines = [
			MARK,
			`printf '%s\\n' "\${1:-}" >>${q(join(this.dir, `calls/${id}.modes`))}`,
			`TITLE=${q(title)}`,
			`RECOMMENDED=${recommended ? 'yes' : 'no'}`,
			`BLOCKED_BY=${q(blockedBy)}`,
			`BLOCKED_NAME=${q(blockedName)}`,
			`BLOCKED_ALL=${blockedAll ? 'yes' : 'no'}`,
			`TIMEOUT=${timeout}`,
			`IN=${q(this.inputs(id))}`,
			`scan() { ${scan}; }`,
			...(runCmd ? [`run_cmd() { ${runCmd}; }`] : []),
			...(runItem ? [
				'run_item() {',
				`  printf '%s\\n' "$1" >>${q(join(this.dir, `calls/${id}.items`))}`,
				'  [ "${1%/*}" = "$IN" ] || { echo "fixture: not one of its inputs: $1"; return 1; }',
				'  local name=${1##*/}',
				'  case "$name" in',
				'    fail*) echo "fixture failure"; return 1 ;;',
				`    slow*) : >${marks}/"start-$name"; until [ -e ${marks}/"release-$name" ]; do sleep 0.05; done ;;`,
				'  esac',
				`  mv -- "$1" ${q(this.moved(id))}/`,
				'}',
			] : []),
			'source "$TMPURA_LIB/task.sh"',
			'',
		];
		writeFileSync(join(user ? join(this.home, '.config/tmpura/tasks') : join(this.pkg, 'tasks'), `${id}.sh`), lines.join('\n'));
	}

	/** Stages a built-in task from the repo's tasks/ as a fixture (its commands should be stubs in bin/). */
	builtIn(id) {
		const script = readFileSync(join(REPO, 'tasks', `${id}.sh`), 'utf8');
		writeFileSync(join(this.pkg, 'tasks', `${id}.sh`), `${MARK}\n${script}`);
	}

	/** A file in the task's inputs, kb kB in size; its content starts with its name. */
	input(task, name, kb = 4) {
		const file = join(this.inputs(task), name);
		writeFileSync(file, name.padEnd(kb * 1024, '.'));
		return file;
	}

	/** Contents of the files now, to compare with later. */
	snapshot = files => Object.fromEntries(files.map(f => [f, readFileSync(f, 'utf8')]));
	contents = files => Object.fromEntries(files.map(f => [f, existsSync(f) ? readFileSync(f, 'utf8') : null]));
	movedFiles = task => readdirSync(this.moved(task)).sort();

	/** Calls of the task script ("meta", "scan", "run") and of its run_item. */
	modes = task => lines(join(this.dir, `calls/${task}.modes`));
	calls = task => lines(join(this.dir, `calls/${task}.items`));
	started = name => existsSync(join(this.dir, 'marks', `start-${name}`));
	release = name => writeFileSync(join(this.dir, 'marks', `release-${name}`), '');

	/**
	 * Starts a Node child with tsx and the guard. Returns its output so far, done (after close) and
	 * line(re): the first complete line of stdout or stderr that matches.
	 */
	start(script, args = [], {input = '', keepStdin = false} = {}) {
		const child = spawn(process.execPath, ['--import', TSX, '--import', GUARD, script, ...args], {cwd: this.pkg, env: this.env});
		return this.watch(child, input, keepStdin);
	}

	watch(child, input = '', keepStdin = false) {
		this.procs.add(child);
		const run = {child, stdout: '', stderr: '', closed: false};
		const waiters = [];
		const found = re => [run.stdout, run.stderr].flatMap(s => s.split('\n').slice(0, -1)).find(l => re.test(l));
		const check = () => {
			for (const w of [...waiters]) {
				const line = found(w.re);
				if (line !== undefined) waiters.splice(waiters.indexOf(w), 1), w.resolve(line);
				else if (run.closed) waiters.splice(waiters.indexOf(w), 1), w.reject(new Error(`exited (${run.code ?? run.signal}) without a line matching ${w.re}\n${run.stderr}`));
			}
		};
		child.stdout.setEncoding('utf8').on('data', d => (run.stdout += d, check()));
		child.stderr.setEncoding('utf8').on('data', d => (run.stderr += d, check()));
		run.done = new Promise(resolve => {
			const end = (code, signal) => {
				if (run.closed) return;
				Object.assign(run, {closed: true, code, signal});
				this.procs.delete(child);
				check();
				resolve({code, signal, stdout: run.stdout, stderr: run.stderr});
			};
			child.on('close', end);
			child.on('error', e => (run.stderr += e.message, end(null, null)));
		});
		run.line = re => new Promise((resolve, reject) => (waiters.push({re, resolve, reject}), check()));
		child.stdin.on('error', () => {});
		if (!keepStdin) child.stdin.end(input);
		return run;
	}

	/** Runs the staged tmpura (src/main.tsx) to the end. */
	tmpura(args, opts) {
		return this.start(join(this.pkg, 'src/main.tsx'), args, opts).done;
	}

	/**
	 * Runs the staged tmpura in a pseudo-terminal (script(1)) with one side redirected: 'stdin' from
	 * /dev/null, or 'stdout' into a pipe. Its output comes through the terminal, with \r\n line ends.
	 */
	terminal(args, redirect) {
		const cmd = [process.execPath, '--import', TSX, '--import', GUARD, join(this.pkg, 'src/main.tsx'), ...args].map(q).join(' ');
		const shell = redirect === 'stdin' ? `${cmd} </dev/null` : `set -o pipefail; ${cmd} | cat`;
		// script(1) needs a stdin it can query: /dev/null, not Node's socket.
		return this.watch(spawn('bash', ['-c', `script -q /dev/null bash -c ${q(shell)} </dev/null`], {cwd: this.pkg, env: this.env})).done;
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
			event: async name => JSON.parse(await run.line(new RegExp(`^\\{"event":"${name}"`))),
		};
	}

	/** A process with token in its command line that keeps file open (for BLOCKED_BY = token). */
	async hold(file, token) {
		const child = spawn(process.execPath, ['-e', "require('fs').openSync(process.argv[2], 'r'); console.log('ready'); setInterval(() => {}, 1e6)", token, file], {cwd: this.dir, env: this.env});
		const run = this.watch(child);
		await run.line(/^ready$/);
		return child;
	}

	/** Runs a fixture task script directly with bash: `<task> scan` or `<task> run` with NUL-separated ids. */
	async bash(task, mode, {ids = [], env = {}} = {}) {
		const child = spawn('bash', [join(this.pkg, 'tasks', `${task}.sh`), mode], {cwd: this.dir, detached: true, env: {...this.env, TMPURA_LIB: join(this.pkg, 'lib'), ...env}});
		const {code, stdout} = await this.watch(child, ids.map(id => `${id}\0`).join('')).done;
		return {code, lines: stdout.split('\n').filter(Boolean).map(l => l.split('\t'))};
	}

	/** Process groups of the fixture task scripts still running: their command line names this case's scripts. */
	taskGroups() {
		const ps = spawnSync('ps', ['-A', '-o', 'pgid=,command=']).stdout.toString();
		const scripts = [join(this.pkg, 'tasks/'), join(this.home, '.config/tmpura/tasks/')];
		return [...new Set(ps.split('\n').filter(l => scripts.some(s => l.includes(s))).map(l => Number(l.trim().split(/\s+/)[0])))];
	}

	/** True once no fixture task script of this case runs (polls for a while). */
	async noFixtureProcesses() {
		for (let n = 0; n < 30; n++, await sleep(100)) if (!this.taskGroups().length) return true;
		return false;
	}

	async teardown() {
		const closed = [...this.procs].map(p => new Promise(done => (p.exitCode !== null || p.signalCode !== null ? done() : p.on('close', done))));
		for (const p of this.procs) p.kill('SIGKILL');
		// Task scripts run in their own process groups (detached), so the children's kill does not reach them.
		for (const pgid of this.taskGroups()) {
			try {
				if (pgid > 1) process.kill(-pgid, 'SIGKILL');
			} catch {}
		}
		await Promise.all(closed);
	}
}

const lines = file => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : []);

/** The report path a headless run prints ("report: …" or "report (scan only, …): …"). */
export const reportPath = output => /^report[^:\n]*: (\/.+\.txt)$/m.exec(output)?.[1];

/**
 * Reads a report pair and checks that the text and the JSON report agree on every item's task, outcome and
 * reason and on the counts. Returns the JSON report.
 */
export function reportPair(txtFile) {
	const txt = readFileSync(txtFile, 'utf8');
	const json = JSON.parse(readFileSync(txtFile.replace(/\.txt$/, '.json'), 'utf8'));
	const word = {ok: json.dryRun ? 'would clean' : 'cleaned', failed: 'failed', skipped: 'skipped', interrupted: 'interrupted', found: 'found'};

	const section = txt.split('\nItems\n-----\n')[1].split('\n\n')[0];
	const fromTxt = [];
	let task = null;
	for (const l of section.split('\n').filter(Boolean)) {
		if (!l.startsWith('  ')) {
			task = /\[([^\]]+)\](?:, risk: .*)?$/.exec(l)?.[1];
			assert.ok(task, `task heading: ${l}`);
			continue;
		}
		const m = /^ {2}(would clean|cleaned|failed|skipped|interrupted|found) +(?:\?|[\d.]+ [kMG]B) {2}(.*)$/.exec(l);
		assert.ok(m, `item line: ${l}`);
		fromTxt.push(`${task} ${m[1]} ${m[2]}`);
	}
	const fromJson = json.items.map(i => `${i.task} ${word[i.status]} ${i.name}${i.reason ? `: ${i.reason}` : ''}`);
	assert.deepEqual(fromTxt.sort(), fromJson.sort());

	const count = (label, optional = false) => {
		const m = new RegExp(`^${label}: +(\\d+)`, 'm').exec(txt);
		assert.ok(m || optional, `no "${label}:" line`);
		return m ? Number(m[1]) : 0;
	};
	const s = json.summary;
	if (json.scanOnly) {
		assert.equal(count('Found'), s.items);
		assert.equal(count('Recommended'), s.recommended.items);
	} else {
		assert.equal(count('Items'), s.items);
		assert.equal(count(json.dryRun ? 'Would clean' : 'Cleaned'), s.cleaned.items);
		assert.equal(count('Failed'), s.failed);
		assert.equal(count('Skipped'), s.skipped);
		assert.equal(count('Interrupted', s.interrupted === 0), s.interrupted); // the line appears only when there are some
	}
	return json;
}

/** Item outcomes of a JSON report or an engine-child result, by item id: [status, reason]. Ids must be unique. */
export function outcomes(items) {
	const ids = items.map(i => i.id);
	assert.equal(new Set(ids).size, ids.length, `duplicate item ids: ${ids}`);
	return Object.fromEntries(items.map(i => [i.id, [i.status, i.reason ?? i.error ?? null]]));
}

/** Waits until check() is true, up to ms. */
export async function until(check, ms = 10000) {
	for (const end = Date.now() + ms; !check(); await sleep(50)) if (Date.now() > end) throw new Error(`timed out waiting for ${check}`);
}
