// Advice: which apps to quit or restart to free disk space, from three sources: items the scan found in use,
// "restart" lines of tasks (what an app removes itself when it starts, on_restart in lib/task.sh), and deleted
// files that a running process still holds open. tmpura never quits an app.

import {execFile} from 'node:child_process';
import {type Block, humanKb, isOption, type Task} from './engine.ts';

export interface Restart {
	app: string;
	action: 'quit-and-clean' | 'restart'; // quit-and-clean: tmpura can clean its files once it is closed
	kb: number;
	exact: boolean; // false: a rough size, shown with "~"
	detail: string;
	pids: number[];
	runningSec: number | null; // of its oldest process
}

const MIN_KB = 200 * 1024; // less is not worth a restart
const SYSTEM = /^\/(System|sbin|usr\/(?!local\/))/; // not for the user to restart

/** stdout of a command, also when it exits non-zero (lsof and pgrep do with partial or no results); '' if missing. */
const output = (command: string, args: string[]) =>
	new Promise<string>(done => execFile(command, args, {timeout: 30000, maxBuffer: 64 * 1024 * 1024}, (_, stdout) => done(stdout)));

/** Seconds from ps etime: [[dd-]hh:]mm:ss. */
const seconds = (etime: string) => {
	const [clock, days = '0'] = etime.split('-').reverse();
	return clock.split(':').reduce((s, n) => s * 60 + Number(n), 0) + Number(days) * 86400;
};

/** The app bundle a process belongs to (the outermost one, for helpers), else the name of its binary. */
const appName = (path: string) => /\/([^/]+)\.app\//.exec(path)?.[1] ?? path.split('/').at(-1)!;

interface Held {
	bytes: number;
	exact: boolean;
	pids: Set<number>;
}

/** Deleted files still open, one entry per file however many processes hold it (lsof -F: one field per line). */
async function heldFiles() {
	const files = new Map<string, Held>();
	let pid = 0;
	let fd: Record<string, string> = {};
	const flush = () => {
		if (fd.t === 'REG' && fd.D && fd.i && fd.s) {
			const key = `${fd.D}:${fd.i}`;
			const file = files.get(key) ?? {bytes: 0, exact: true, pids: new Set<number>()};
			file.bytes = Math.max(file.bytes, Number(fd.s));
			if (fd.a === 'w' || fd.a === 'u') file.exact = false; // open for writing: it can still grow
			file.pids.add(pid);
			files.set(key, file);
		}
		fd = {};
	};
	for (const line of (await output('lsof', ['-nP', '-w', '+L1', '-FpfatDsi'])).split('\n')) {
		if (line[0] === 'p' || line[0] === 'f') flush();
		if (line[0] === 'p') pid = Number(line.slice(1));
		else fd[line[0]] = line.slice(1);
	}
	flush();
	return [...files.values()];
}

export async function restartAdvice(tasks: Task[]): Promise<Restart[]> {
	const found = new Map<string, {app: string; action: Restart['action']; kb: number; exact: boolean; details: Set<string>; pids: Set<number>}>();
	const add = (app: string, action: Restart['action'], kb: number, exact: boolean, detail: string, pids: Iterable<number>) => {
		const key = `${action}\t${app}`;
		const r = found.get(key) ?? {app, action, kb: 0, exact: true, details: new Set(), pids: new Set()};
		r.kb += kb;
		r.exact &&= exact;
		r.details.add(detail);
		for (const p of pids) r.pids.add(p);
		found.set(key, r);
	};

	for (const t of tasks) {
		if (t.error || !t.blockedBy) continue;
		const busy = t.items.filter(i => i.inUse && i.recommended && !isOption(i));
		if (!busy.length && !t.restarts.length) continue;
		const pids = (await output('pgrep', ['-f', t.blockedBy])).split('\n').filter(Boolean).map(Number);
		// Never exact: the app writes to these files until it quits.
		for (const i of busy) add(i.inUse, 'quit-and-clean', i.kb ?? 0, false, t.title, pids);
		for (const r of t.restarts) add(t.blockedName, 'restart', r.kb, r.exact, r.text, pids);
	}

	const held = await heldFiles();
	const pids = [...new Set([...[...found.values()].flatMap(r => [...r.pids]), ...held.flatMap(f => [...f.pids])])];
	const procs = new Map<number, {path: string; sec: number}>();
	if (pids.length) for (const line of (await output('ps', ['-o', 'pid=,etime=,comm=', '-p', pids.join(',')])).split('\n')) {
		const m = /^\s*(\d+)\s+([\d:-]+)\s+(.+?)\s*$/.exec(line);
		if (m) procs.set(Number(m[1]), {path: m[3], sec: seconds(m[2])});
	}
	for (const f of held) {
		const holders = [...f.pids].map(p => procs.get(p)?.path);
		// Held by several apps, or by a system process: restarting one app does not free it.
		if (holders.some(p => !p || SYSTEM.test(p)) || new Set(holders.map(p => appName(p!))).size !== 1) continue;
		add(appName(holders[0]!), 'restart', f.bytes / 1024, f.exact, 'deleted files it still holds open', f.pids);
	}

	return [...found.values()]
		.filter(r => r.kb >= MIN_KB)
		.sort((a, b) => b.kb - a.kb)
		.map(({details, pids, ...r}) => {
			const running = [...pids].filter(p => procs.has(p)).sort((a, b) => a - b);
			return {...r, kb: Math.round(r.kb), detail: [...details].join(', '), pids: running, runningSec: running.length ? Math.max(...running.map(p => procs.get(p)!.sec)) : null};
		});
}

const age = (sec: number) => {
	const [n, unit] = sec >= 86400 ? [sec / 86400, 'day'] : sec >= 3600 ? [sec / 3600, 'hour'] : [sec / 60, 'minute'];
	return `${Math.floor(n)} ${unit}${Math.floor(n) === 1 ? '' : 's'}`;
};
const size = (kb: number, exact: boolean) => `${exact ? '' : '~'}${humanKb(kb)}`;

/** The advice as an analysis finding; null when there is none. */
export function restartBlock(list: Restart[]): Block | null {
	if (!list.length) return null;
	return {
		level: 'info',
		title: `Quit or restart apps to free ${size(list.reduce((s, r) => s + r.kb, 0), list.every(r => r.exact))}`,
		bars: [],
		text: [
			'Save your work first: tmpura never quits an app. A cache grows back while you use the app.',
			'"~" marks a rough size: the files can still change, or the app may remove only some of them. Time Machine snapshots can keep the space for up to a day. Enter copies a command that lists the processes.',
		],
		command: '',
		rows: list.map(r => ({
			label: `${size(r.kb, r.exact).padStart(8)}  ${r.app}: ${r.action === 'restart' ? 'restart it' : 'quit it, then scan and clean again'} (${[
				r.detail,
				...(r.pids.length > 1 ? [`${r.pids.length} processes`] : []),
				...(r.runningSec === null ? [] : [`running ${age(r.runningSec)}`]),
			].join('; ')})`,
			copy: r.pids.length ? `ps -o pid,tty,etime,command -p ${r.pids.join(',')}` : '',
		})),
	};
}
