// Full-screen dashboard with two tabs: Cleanup (scan, select, run) and Analysis (findings to act on by hand).

import {Box, Spacer, Text, useApp, useInput, useWindowSize} from 'ink';
import {spawn, spawnSync} from 'node:child_process';
import {homedir} from 'node:os';
import type React from 'react';
import {useEffect, useRef, useState} from 'react';
import {configError} from './config.ts';
import {autoCheckOff, fetchLatest, isNewer} from './update.ts';
import {type Bar, type Engine, humanKb, refillKb, type Item, type Level, SECTIONS, type Task, VERSION, isOption, itemName, signedKb} from './engine.ts';

// const SPIN = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏';
const SPIN = ' ∙○◎●◉⦿◉●◎○∙  ';
// const SPIN = '–––\\\\|||///';
const HOME = homedir();
const SORTS = ['size', 'name', 'created'] as const;
const MIN_KB = [0, 1024, 10240, 102400, 1048576];
const MIN_AGE_DAYS = [0, 30, 90, 365];
const DAY = 86400000;

type Tab = 'cleanup' | 'analysis';
// run → (stop: asks to stop) → finished: report shown until OK
type Phase = 'scan' | 'idle' | 'confirm' | 'run' | 'stop' | 'finished';
type Sort = (typeof SORTS)[number];

const tilde = (p: string) => (p.startsWith(HOME) ? `~${p.slice(HOME.length)}` : p);
const sumKb = (items: Item[]) => (items.every(i => i.kb === null) ? null : items.reduce((s, i) => s + (i.kb ?? 0), 0));
const date = (ms: number | null) => (ms ? new Date(ms).toISOString().slice(0, 10) : '');
const windowStart = (cursor: number, len: number, height: number) => Math.max(0, Math.min(cursor - Math.floor(height / 3), len - height));
const next = <T,>(list: readonly T[], x: T) => list[(list.indexOf(x) + 1) % list.length];
const countItems = (n: number) => `${n} item${n === 1 ? '' : 's'}`;

function copyToClipboard(text: string) {
	const tools = process.platform === 'darwin' ? [['pbcopy']] : process.platform === 'win32' ? [['clip']] : [['wl-copy'], ['xclip', '-selection', 'clipboard']];
	return tools.some(([cmd, ...args]) => spawnSync(cmd, args, {input: text}).status === 0);
}

function openFile(file: string) {
	const [cmd, ...args] = process.platform === 'darwin' ? ['open', file] : process.platform === 'win32' ? ['cmd', '/c', 'start', '', file] : ['xdg-open', file];
	spawn(cmd, args, {detached: true, stdio: 'ignore'}).unref();
}

function wrap(text: string, width: number) {
	const lines: string[] = [];
	let line = '';
	for (const word of text.split(' ')) {
		if (line && line.length + word.length + 1 > width) {
			lines.push(line);
			line = word;
		} else line = line ? `${line} ${word}` : word;
	}
	return [...lines, line];
}

const tag = (items: Item[]) => {
	if (items.every(i => i.manual)) return <Text color="red">careful</Text>;
	const rec = items.filter(i => i.recommended).length;
	return rec === items.length ? <Text color="green">recommended</Text> : rec ? <Text color="cyan">mixed</Text> : <Text color="yellow">review</Text>;
};

/** Size-weighted progress; items of unknown size count as the average known one. */
function estimate(items: Item[]) {
	const known = items.filter(i => i.kb !== null);
	const avg = known.length ? known.reduce((s, i) => s + i.kb!, 0) / known.length || 1 : 1;
	const weight = (i: Item) => i.kb ?? avg;
	const total = items.reduce((s, i) => s + weight(i), 0);
	return total ? items.filter(i => i.status !== 'pending').reduce((s, i) => s + weight(i), 0) / total : 0;
}

type BarPart = {seg: Bar['segments'][number]; size: number; full: string; label: string};

/** Splits the bar width among segments; a label goes inside its segment only if it fits. */
function layoutBar(bar: Bar, width: number): BarPart[] {
	const total = bar.segments.reduce((s, x) => s + x.kb, 0) || 1;
	width = Math.max(0, width); // a narrow window must not give negative segment sizes
	let acc = 0;
	return bar.segments.map(seg => {
		const start = Math.round((acc / total) * width);
		acc += seg.kb;
		const size = Math.round((acc / total) * width) - start;
		const full = `${humanKb(seg.kb)} ${seg.label}`;
		return {seg, size, full, label: full.length + 2 <= size ? full : humanKb(seg.kb).length + 2 <= size ? humanKb(seg.kb) : ''};
	});
}
const legendOf = (parts: BarPart[]) => parts.filter(p => p.label !== p.full).map(p => p.full).join(' · ');

/** Labels that do not fit their segment form a legend: after the caption if it fits there, else on the next line. */
function barLines(bar: Bar, width: number) {
	const first = layoutBar(bar, width - bar.caption.length - 3);
	const legend = legendOf(first);
	if (!legend) return {parts: first, inline: '', below: ''};
	const narrowerWidth = width - bar.caption.length - legend.length - 6;
	if (narrowerWidth < 10) return {parts: first, inline: '', below: legend};
	const narrower = layoutBar(bar, narrowerWidth);
	return legendOf(narrower) === legend ? {parts: narrower, inline: legend, below: ''} : {parts: first, inline: '', below: legend};
}

/** [██ 439 GB used ██          ] of 460 GB · 21 GB free */
const BarView = ({parts, caption}: {parts: BarPart[]; caption: string}) => (
	<Text>
		[{parts.map(({seg, size, label}, n) => {
			const left = Math.floor((size - label.length) / 2);
			const text = ' '.repeat(left) + label + ' '.repeat(size - label.length - left);
			return seg.color === 'none' ? <Text key={n}>{text}</Text> : <Text key={n} backgroundColor={seg.color} color="black">{text}</Text>;
		})}] <Text dimColor>{caption}</Text>
	</Text>
);

interface AnalysisLine {
	text: string;
	bar?: {parts: BarPart[]; caption: string};
	focus?: number; // index into focusables; the line is focusable
	part?: number; // belongs to the focusable (highlighted with it)
	color?: string;
	dim?: boolean;
	bold?: boolean;
}

export function Dashboard({engine}: {engine: Engine}) {
	const {exit} = useApp();
	const {columns, rows} = useWindowSize();
	const [, setTick] = useState(0);
	const [tab, setTab] = useState<Tab>('cleanup');
	const [phase, setPhase] = useState<Phase>('scan');
	const [cursor, setCursor] = useState(0);
	const [detail, setDetail] = useState(false);
	const [itemCursor, setItemCursor] = useState(0);
	const [sort, setSort] = useState<Sort>('size');
	const [minKb, setMinKb] = useState(0);
	const [minAge, setMinAge] = useState(0);
	const [nameFilter, setNameFilter] = useState('');
	const [typing, setTyping] = useState(false);
	const [focus, setFocus] = useState(0);
	const [flash, setFlash] = useState('');
	const [logScroll, setLogScroll] = useState(0); // lines scrolled up from the end of the run log, 0 = follow
	const [button, setButton] = useState<'ok' | 'report'>('ok'); // focused button when the run finished
	const touched = useRef(false); // the user changed the selection; keep it after the scan
	const runItems = useRef<Item[]>([]);
	const tick = useRef(0);
	const [showEmpty, setShowEmpty] = useState(false);

	useEffect(() => {
		// Redraw only while something runs (spinners, progress); otherwise on key press.
		const busy = () => !engine.tasks.length || engine.analyzing || engine.tasks.some(t => t.state === 'scanning' || t.state === 'running');
		const timer = setInterval(() => busy() && setTick(++tick.current), 150);
		engine.load().then(scanAll);
		if (!autoCheckOff()) fetchLatest().then(v => {
			if (v && isNewer(v, VERSION)) engine.update = v;
			setTick(++tick.current);
		});
		return () => clearInterval(timer);
	}, []);

	async function scanAll() {
		setPhase('scan');
		await Promise.all([
			engine.scan().then(() => {
				if (!touched.current) engine.select('recommended');
				keepCursor(false);
				setPhase('idle');
				return engine.adviseRestart();
			}),
			engine.analyze(),
		]);
	}

	const here = useRef<{entry?: {task: Task; opt?: Item}; cursor: number}>({cursor: 0});
	/** Keeps the cursor on the same task when rows appear or disappear. */
	function keepCursor(withEmpty: boolean) {
		const {entry, cursor: was} = here.current;
		if (!was) return;
		const list = navOf(withEmpty);
		const same = list.findIndex(e => e.task === entry?.task && e.opt === entry?.opt);
		const before = list.filter(e => entry && engine.tasks.indexOf(e.task) < engine.tasks.indexOf(entry.task)).length;
		setCursor(same >= 0 ? same : entry ? Math.max(0, before - 1) : list.length);
	}
	const tasks = engine.tasks;
	// Main list entries: each task, then its options ("also: …") as rows of their own; one past the last is the Run button.
	// After the scan, tasks with nothing to clean are hidden (h shows them); one with a note stays.
	const isIdle = (t: Task) => t.state === 'empty' && !t.notes.length && !t.denied.length;
	const navOf = (withEmpty: boolean): {task: Task; opt?: Item}[] =>
		engine.tasks.filter(t => withEmpty || !isIdle(t)).flatMap(t => [{task: t}, ...t.items.filter(isOption).map(opt => ({task: t, opt}))]);
	const nav = navOf(showEmpty || phase === 'scan');
	const hidden = showEmpty || phase === 'scan' ? 0 : tasks.filter(isIdle).length;
	here.current = {entry: nav[cursor], cursor};
	const task = nav[cursor]?.task as Task;
	const opt = detail ? undefined : nav[cursor]?.opt;
	const runFocused = !detail && tab === 'cleanup' && cursor === nav.length && nav.length > 0; // the Run button below the list
	const spin = SPIN[tick.current % SPIN.length];
	const selected = engine.selected();
	const thin = engine.thinItem(); // Time Machine local snapshots were found: they keep what the run deletes
	const runView = phase === 'run' || phase === 'stop' || phase === 'finished'; // the run log takes most of the screen
	const runListHeight = Math.max(5, Math.floor((rows - 3) * 0.3));
	const infoHeight = runView ? rows - 3 - runListHeight : tab === 'cleanup' ? 6 : 0;
	const bodyHeight = Math.max(5, rows - 3 - infoHeight); // header, progress, footer, info panel
	const listHeight = bodyHeight - 2;

	// ---------- detail: filtered and sorted items of the current task ----------
	const visible = !task ? [] : task.items
		.filter(i => (i.kb ?? 0) >= MIN_KB[minKb])
		.filter(i => !MIN_AGE_DAYS[minAge] || (i.created !== null && Date.now() - i.created > MIN_AGE_DAYS[minAge] * DAY))
		.filter(i => !nameFilter || i.id.toLowerCase().includes(nameFilter.toLowerCase()))
		.sort(sort === 'size' ? (a, b) => (b.kb ?? 0) - (a.kb ?? 0) : sort === 'name' ? (a, b) => a.id.localeCompare(b.id) : (a, b) => (a.created ?? 0) - (b.created ?? 0));
	const item = visible[itemCursor];

	// ---------- analysis: blocks flattened to lines ----------
	const focusables: string[] = []; // what Enter copies, '' = nothing
	const blockStarts: number[] = []; // the title line of each finding
	const lines: AnalysisLine[] = [];
	const textWidth = columns - 8;
	for (const b of engine.findings) {
		const f = focusables.push(b.command) - 1;
		blockStarts.push(f);
		lines.push({text: `${b.level === 'warn' ? '▲' : '■'} ${b.title}`, focus: f, color: b.level === 'warn' ? 'red' : 'cyan', bold: true});
		for (const bar of b.bars) {
			const {parts, inline, below} = barLines(bar, columns - 10);
			lines.push({text: '', bar: {parts, caption: inline ? `${bar.caption} · ${inline}` : bar.caption}, part: f});
			if (below) lines.push({text: `  ${below}`, part: f, dim: true});
		}
		for (const t of b.text) for (const l of wrap(t, textWidth)) lines.push({text: `  ${l}`, part: f, dim: true});
		if (b.command) lines.push({text: `  $ ${b.command}`, part: f, color: 'magenta'});
		for (const r of b.rows) lines.push({text: `  ${r.label}`, focus: focusables.push(r.copy) - 1});
		lines.push({text: ''});
	}

	// ---------- input ----------
	const toggle = (items: Item[]) => {
		const own = items.filter(engine.selectable);
		if (!own.length) return;
		const on = own.some(i => !i.selected);
		for (const i of own) i.selected = on;
		touched.current = true;
	};
	const say = (text: string) => {
		setFlash(text.length > 70 ? `${text.slice(0, 69)}…` : text);
		setTimeout(() => setFlash(''), 2500);
	};
	const startRun = async () => {
		runItems.current = selected;
		setTab('cleanup');
		setDetail(false);
		setLogScroll(0);
		setButton('ok');
		setPhase('run');
		await engine.run({via: 'dashboard'});
		setPhase('finished');
	};
	const refresh = () => {
		if (phase !== 'idle' || engine.analyzing) return say('Wait until the scan and analysis finish');
		touched.current = false;
		runItems.current = [];
		setDetail(false);
		keepCursor(true);
		engine.reset();
		scanAll();
	};
	/** Ctrl+A / Ctrl+R / Ctrl+N: all, recommended or no items (only the shown ones in the item list). */
	const selectLevel = (level: Level) => {
		touched.current = true;
		if (!detail) return engine.select(level);
		for (const i of visible.filter(engine.selectable)) i.selected = !i.manual && (level === 'all' || (level === 'recommended' && i.recommended));
	};
	const levelKey = (input: string): Level | undefined => ({a: 'all', r: 'recommended', n: 'none'} as Record<string, Level>)[input];
	const move = (pos: number, len: number, key: {upArrow: boolean; downArrow: boolean; pageUp: boolean; pageDown: boolean; home: boolean; end: boolean}) =>
		key.home ? 0 : key.end ? Math.max(0, len - 1) : Math.max(0, Math.min(len - 1, pos + (key.upArrow ? -1 : key.downArrow ? 1 : key.pageUp ? -listHeight : key.pageDown ? listHeight : 0)));

	useInput((input, key) => {
		setTick(++tick.current);
		if (key.ctrl && input === 'c') {
			if (phase === 'stop') engine.stop();
			if (phase === 'run' || phase === 'stop') setPhase(engine.stopping || phase === 'stop' ? 'run' : 'stop');
			else exit();
			return;
		}
		if (typing) {
			if (key.return) setTyping(false);
			else if (key.escape) {
				setTyping(false);
				setNameFilter('');
			}
			else if (key.backspace || key.delete) setNameFilter(nameFilter.slice(0, -1));
			else if (input && !key.ctrl && !key.meta) setNameFilter(nameFilter + input);
			setItemCursor(0);
			return;
		}
		if (phase === 'confirm') {
			if (key.return) startRun();
			else if (key.escape) setPhase('idle');
			else if (input === 't' && thin) toggle([thin]);
			return;
		}
		if (phase === 'stop') {
			if (key.return) engine.stop();
			if (key.return || key.escape) setPhase('run');
			return;
		}
		if (runView) {
			const page = Math.max(1, logHeight - 1);
			const delta = key.upArrow ? 1 : key.downArrow ? -1 : key.pageUp ? page : key.pageDown ? -page : 0;
			if (delta) setLogScroll(Math.max(0, Math.min(maxScroll, logScroll + delta)));
			else if (phase === 'run' && key.escape && !engine.stopping) setPhase('stop');
			else if (phase === 'finished') {
				if (key.leftArrow || key.rightArrow || key.tab) setButton(button === 'ok' ? 'report' : 'ok');
				else if (key.return && button === 'report') engine.reportFile ? openFile(engine.reportFile) : say('No report was saved');
				else if (key.return || key.escape) setPhase('idle');
				else if (input === 'q') exit();
			}
			return;
		}
		if (input === 'q') return exit();
		if (key.tab) return setTab(tab === 'cleanup' ? 'analysis' : 'cleanup');
		if (input === 'r' && !key.ctrl) return refresh();
		// Ctrl+E works in every terminal; Ctrl+Enter / Cmd+Enter only with the kitty keyboard protocol.
		if (tab === 'cleanup' && ((key.ctrl && input === 'e') || (key.return && (key.ctrl || key.super)))) {
			if (phase === 'idle' && selected.length) setPhase('confirm');
			return;
		}
		if (key.ctrl && levelKey(input) && tab === 'cleanup') return selectLevel(levelKey(input)!);

		if (tab === 'analysis') {
			if (key.return && focusables[focus]) say(copyToClipboard(focusables[focus]) ? `Copied: ${focusables[focus]}` : 'Copy failed: no clipboard tool');
			else if (key.rightArrow || input === 'n') setFocus(blockStarts.find(f => f > focus) ?? focus);
			else if (key.leftArrow || input === 'p') setFocus(blockStarts.findLast(f => f < focus) ?? 0);
			else setFocus(move(focus, focusables.length, key));
			return;
		}

		if (detail && task) {
			if (key.escape || key.leftArrow) setDetail(false);
			else if ((input === ' ' || input === 'x') && item) toggle([item]);
			else if (input === 's') setSort(next(SORTS, sort));
			else if (input === 'f') {
				setMinKb((minKb + 1) % MIN_KB.length);
				setItemCursor(0);
			} else if (input === 'd') {
				setMinAge((minAge + 1) % MIN_AGE_DAYS.length);
				setItemCursor(0);
			}
			else if (input === '/') setTyping(true);
			else setItemCursor(move(itemCursor, visible.length, key));
			return;
		}

		if (runFocused && key.return) {
			if (phase === 'idle' && selected.length) setPhase('confirm');
			else say(selected.length ? 'Wait until the scan finishes' : 'Select items first');
		} else if ((input === ' ' || input === 'x') && opt) toggle([opt]);
		else if ((input === ' ' || input === 'x') && task) {
			// Items to pick by hand are never selected through their task.
			const group = task.items.filter(i => !isOption(i) && !i.manual);
			if (!group.some(engine.selectable) && task.items.some(i => i.manual)) say('Pick these one by one: Enter opens the list');
			else toggle(group);
		} else if (input === 'h') {
			keepCursor(!showEmpty);
			setShowEmpty(!showEmpty);
		} else if (input === 'n' || input === 'p') {
			const starts = nav.flatMap((e, n) => (!e.opt && e.task.section !== nav[n - 1]?.task.section ? [n] : []));
			setCursor((input === 'n' ? starts.find(n => n > cursor) ?? nav.length : starts.findLast(n => n < cursor)) ?? 0);
		}
		else if ((key.return || key.rightArrow) && task?.items.length) {
			setDetail(true);
			setItemCursor(0);
			setSort('size');
			setMinKb(0);
			setMinAge(0);
			setNameFilter('');
		} else setCursor(move(cursor, nav.length + 1, key));
	});

	// ---------- header: title and tabs ----------
	const tabLabel = (t: Tab, label: string) => (
		<Text inverse={tab === t} bold={tab === t} color={tab === t ? 'cyan' : 'gray'}> {label} </Text>
	);
	const header = (
		<Box height={1} flexShrink={0}>
			<Text bold color="cyan" >🍤tmpura </Text>
			<Text color="gray">v{VERSION} </Text>
			{engine.update ? <Text color="yellow">→ {engine.update} available (tmpura upgrade) </Text> : null}
			{configError ? <Text color="red">config.json invalid, defaults used (tmpura -h) </Text> : null}
			<Spacer  />
			{tabLabel('cleanup', '🧽 Cleanup')}
			<Text> </Text>
			{tabLabel('analysis', `${engine.analyzing ? `${spin}` : '🔎'} Analysis`)}
			<Box flexGrow={1} />
			{engine.dryRun ? <Text color="yellow">dry run · </Text> : null}
			<Text>free <Text bold>{humanKb(engine.freeNow)}</Text></Text>
		</Box>
	);

	// ---------- cleanup: task list ----------
	const taskRow = (t: Task, n: number) => {
		const main = t.items.filter(i => !isOption(i)); // options have rows of their own
		const own = main.filter(engine.selectable);
		const sel = own.filter(i => i.selected).length;
		const inUse = main.filter(i => i.inUse);
		const box = !own.length ? (inUse.length ? '[!]' : '   ') : sel === 0 ? '[ ]' : sel === own.length ? '[x]' : '[~]';
		const pending = main.filter(i => i.status === 'pending');
		const done = t.items.filter(i => i.status === 'ok').length;
		const errs = t.items.filter(i => i.status === 'err').length;
		const status =
			t.state === 'waiting' ? <Text dimColor>waiting</Text>
			: t.state === 'scanning' ? <Text color="cyan">{spin} scanning</Text>
			: t.state === 'empty' ? t.denied.length ? <Text color="yellow">no access</Text> : <Text dimColor>nothing</Text>
			: t.state === 'error' ? <Text color="red">{t.timedOut ? 'timed out' : 'error'}{main.length ? `, ${main.length} found` : ''}</Text>
			: t.state === 'running' ? <Text color="cyan">{spin} {done + errs}/{done + errs + t.items.filter(i => i.selected && engine.selectable(i)).length}</Text>
			: errs ? <Text color="red">✗ {errs} · ✓ {done}</Text>
			: t.state === 'done' ? <Text color="green">✓ {done}</Text>
			: inUse.length && inUse.length === main.length ? <Text color="yellow">in use: {inUse[0].inUse}</Text>
			: inUse.length ? <Text color="yellow">{countItems(pending.length)}, {inUse.length} in use</Text>
			: <Text dimColor>{countItems(pending.length)}</Text>;
		const active = n === cursor;
		return (
			<Box key={t.id}>
				<Box width={6} flexShrink={0}>
					<Text color="cyan">{active ? '›' : ' '} </Text>
					<Text color={inUse.length && !own.length ? 'yellow' : undefined}>{box}</Text>
				</Box>
				<Box flexGrow={1} flexShrink={1}>
					<Text bold={active} dimColor={t.state === 'empty'} wrap="truncate-end">{t.title}</Text>
				</Box>
				<Box width={13} flexShrink={0} justifyContent="flex-end">{main.length ? tag(main) : <Text> </Text>}</Box>
				<Box width={10} flexShrink={0} justifyContent="flex-end"><Text>{pending.length ? humanKb(sumKb(pending)) : ''}<Text color="cyan">{pending.some(i => i.refills) ? ' ↻' : '  '}</Text></Text></Box>
				<Box width={24} flexShrink={0} justifyContent="flex-end">{status}</Box>
			</Box>
		);
	};

	const optRow = (t: Task, o: Item, n: number) => {
		const active = n === cursor;
		return (
			<Box key={`${t.id}${o.id}`}>
				<Box width={6} flexShrink={0}>
					<Text color="cyan">{active ? '›' : ' '}</Text>
				</Box>
				<Box flexGrow={1} flexShrink={1}>
					<Text bold={active} dimColor={!active && !o.selected} wrap="truncate-end">
						<Text dimColor>└ </Text>
						<Text color={o.inUse ? 'yellow' : undefined}>{o.inUse ? '[!]' : !engine.selectable(o) ? '   ' : o.selected ? '[x]' : '[ ]'}</Text> {o.label || o.id}
					</Text>
				</Box>
				<Box width={13} flexShrink={0} justifyContent="flex-end">{tag([o])}</Box>
				<Box width={10} flexShrink={0} justifyContent="flex-end"><Text>{o.status === 'pending' && o.kb !== null ? humanKb(o.kb) : ''}  </Text></Box>
				<Box width={24} flexShrink={0} justifyContent="flex-end">
					{o.status === 'ok' ? <Text color="green">✓</Text> : o.status === 'err' ? <Text color="red">✗ {o.error}</Text> : o.status === 'skipped' ? <Text color="yellow">– {o.error}</Text> : o.status === 'interrupted' ? <Text color="red">! interrupted</Text> : <Text dimColor>option</Text>}
				</Box>
			</Box>
		);
	};

	const listRows: ({header: string} | {spacer: string} | {hint: string} | {t: Task; n: number; o?: Item})[] = [];
	nav.forEach(({task: t, opt: o}, n) => {
		const above = nav[n - 1]?.task.section;
		if (!o && above && t.section !== above) listRows.push({spacer: t.section});
		if (!o && t.section !== above) listRows.push({header: SECTIONS[t.section]});
		listRows.push({t, n, o});
	});
	if (hidden) listRows.push({spacer: 'hidden'}, {hint: `${hidden} task${hidden === 1 ? ' has' : 's have'} nothing to clean (h shows them)`});
	const shownTask = runView && engine.current ? nav.findIndex(e => e.task === engine.current!.task && !e.opt) : Math.min(cursor, nav.length - 1);
	const listTop = windowStart(listRows.findIndex(r => 'n' in r && r.n === shownTask), listRows.length, listHeight);

	const taskList = (
		<Box borderStyle="round" borderColor="cyan" flexDirection="column" height={bodyHeight} paddingX={1} flexShrink={0}>
			{listRows.slice(listTop, listTop + listHeight).map(r =>
				'header' in r ? <Text key={r.header} bold color="cyan">{r.header}</Text>
				: 'hint' in r ? <Text key="hint" dimColor>{r.hint}</Text>
				: 'spacer' in r ? <Text key={`gap-${r.spacer}`}> </Text>
				: r.o ? optRow(r.t, r.o, r.n) : taskRow(r.t, r.n),
			)}
		</Box>
	);

	// ---------- cleanup: items of one task ----------
	const itemList = task && (() => {
		const height = listHeight - 1;
		const top = windowStart(itemCursor, visible.length, height);
		const filters = [
			`sort: ${sort} (s)`,
			`min size: ${MIN_KB[minKb] ? `≥ ${humanKb(MIN_KB[minKb])}` : 'any'} (f)`,
			`created: ${MIN_AGE_DAYS[minAge] ? `> ${MIN_AGE_DAYS[minAge]} days ago` : 'any'} (d)`,
			`name: ${typing ? `${nameFilter}▏` : nameFilter || 'any'} (/)`,
		].join(' · ');
		return (
			<Box borderStyle="round" borderColor="cyan" flexDirection="column" height={bodyHeight} paddingX={1} flexShrink={0}>
				<Box flexShrink={0}>
					<Text bold wrap="truncate-end">{task.title} <Text dimColor>· {visible.length}/{countItems(task.items.length)} · </Text><Text color={typing ? 'yellow' : 'gray'}>{filters}</Text></Text>
				</Box>
				{visible.slice(top, top + height).map((i, k) => {
					const n = top + k;
					return (
						<Box key={i.id}>
							<Box width={6} flexShrink={0}>
								<Text color="cyan">{n === itemCursor ? '›' : ' '} </Text>
								<Text color={i.inUse ? 'yellow' : undefined}>{i.inUse ? '[!]' : !engine.selectable(i) ? '   ' : i.selected ? '[x]' : '[ ]'}</Text>
							</Box>
							<Box width={12} flexShrink={0}>
								{i.inUse ? <Text color="yellow">in use</Text> : i.recommended ? <Text color="green">recommended</Text> : i.manual ? <Text color="red">careful</Text> : <Text color="yellow">review</Text>}
							</Box>
							<Box width={10} flexShrink={0} justifyContent="flex-end"><Text>{humanKb(i.kb)}</Text></Box>
							<Box width={12} flexShrink={0} justifyContent="flex-end"><Text dimColor>{date(i.created)}</Text></Box>
							<Box flexGrow={1} flexShrink={1} marginLeft={2}>
								<Text bold={n === itemCursor} wrap={i.label ? 'truncate-end' : 'truncate-start'}>{i.id.startsWith('@') || i.label ? itemName(task, i) : tilde(i.id)}{i.detail ? <Text dimColor bold={false}> · {i.detail}</Text> : null}</Text>
							</Box>
							<Box width={3} flexShrink={0} justifyContent="flex-end">
								{i.status === 'ok' ? <Text color="green">✓</Text> : i.status === 'err' ? <Text color="red">✗</Text> : i.status === 'skipped' ? <Text color="yellow">–</Text> : i.status === 'interrupted' ? <Text color="red">!</Text> : <Text> </Text>}
							</Box>
						</Box>
					);
				})}
			</Box>
		);
	})();

	// ---------- analysis ----------
	const focusLine = lines.findIndex(l => l.focus === focus);
	const analysisTop = windowStart(focusLine, lines.length, listHeight);
	const analysis = (
		<Box borderStyle="round" borderColor="cyan" flexDirection="column" height={bodyHeight} paddingX={1} flexShrink={0}>
			{!lines.length ? <Text dimColor>{engine.analyzing ? `${spin} analyzing…` : 'No findings.'}</Text> : null}
			{lines.slice(analysisTop, analysisTop + listHeight).map((l, k) => {
				const on = l.focus === focus || l.part === focus;
				if (l.bar) return <Box key={k} flexShrink={0}><Text>    </Text><BarView {...l.bar} /></Box>;
				return (
					<Box key={k} flexShrink={0}>
						<Text color="cyan">{l.focus === focus ? '› ' : '  '}</Text>
						<Box flexGrow={1} flexShrink={1}>
							<Text color={l.color} dimColor={l.dim && !on} bold={l.bold || l.focus === focus} inverse={l.focus === focus && l.focus !== undefined && !l.bold} wrap="truncate-middle">{l.text}</Text>
						</Box>
						{l.focus === focus && focusables[focus] ? <Text color="green" dimColor> Copy to clipboard with Enter</Text> : null}
					</Box>
				);
			})}
		</Box>
	);

	// ---------- info panel ----------
	const tasksOf = (list: Item[]) => {
		const set = new Set(list);
		return tasks.filter(t => t.items.some(i => set.has(i)));
	};
	const runTasks = tasksOf(runItems.current);
	const kbOf = (list: Item[]) => list.reduce((s, i) => s + (i.kb ?? 0), 0);
	const now = engine.current;
	// The log area: panel minus border, three status lines, the log's top rule and, when finished, the buttons.
	// Finished: the title line only, and the result panel (border, stats and a blank line, report line, sudo line, buttons).
	const finishedPanel = 2 + 4 + (engine.why.length ? 2 : 0) + 1 + 1 + (engine.planFile ? 1 : 0) + (engine.sudo.length ? 1 : 0) + 3;
	const logHeight = Math.max(1, infoHeight - 2 - 1 - (phase === 'finished' ? 1 + finishedPanel : 3));
	const maxScroll = Math.max(0, engine.runLog.length - logHeight);
	const scroll = Math.min(logScroll, maxScroll);
	const count = (status: Item['status']) => runItems.current.filter(i => i.status === status).length;
	const skipped = count('pending') + count('skipped'); // stopped by the user, or changed or in use at run time
	const doneColor = count('err') || count('interrupted') || skipped ? 'yellow' : 'green';
	const measured = engine.freeNow - engine.freeAtRun;
	const secs = Math.round((engine.runEnded - engine.runStarted) / 1000);
	const duration = secs >= 60 ? `${Math.floor(secs / 60)} min ${secs % 60} s` : `${secs} s`;
	const stat = (label: string, value: React.ReactNode, lines = 1) => (
		<Box height={lines} overflow="hidden">
			<Box width={13} flexShrink={0}><Text dimColor>{label}</Text></Box>
			<Box flexShrink={1}><Text wrap={lines > 1 ? 'wrap' : 'truncate-end'}>{value}</Text></Box>
		</Box>
	);
	const actionButton = (id: typeof button, label: string) => (
		<Box borderStyle={button === id ? 'bold' : 'round'} borderColor={button === id ? doneColor : 'gray'}>
			<Text bold={button === id} inverse={button === id} color={button === id ? doneColor : undefined}>{label}</Text>
		</Box>
	);
	const runLog = engine.runLog;
	const logLines = runLog.slice(Math.max(0, runLog.length - logHeight - scroll), runLog.length - scroll);
	const info = runView ? (
		<>
			<Box flexShrink={0}>
				<Box flexGrow={1} flexShrink={1}>
					<Text bold wrap="truncate-end">
						{phase === 'finished'
							? <Text color={doneColor}>Finished{engine.dryRun ? ' (dry run)' : ''}: {count('ok')} {engine.dryRun ? 'would be cleaned' : 'cleaned'}, {count('err')} failed{count('interrupted') ? `, ${count('interrupted')} interrupted` : ''}{skipped ? `, ${skipped} skipped` : ''}</Text>
							: engine.stopping ? <Text color="yellow">{spin} Stopping after the current item…</Text>
							: now ? <>{spin} Task {runTasks.indexOf(now.task) + 1}/{runTasks.length}: {now.task.title}</> : `${spin} Starting…`}
					</Text>
				</Box>
				<Text dimColor>{scroll ? ` ↑ ${scroll} lines up · ↓ to follow` : ' following the log · ↑↓ scroll'}</Text>
			</Box>
			{phase === 'finished' ? null : (
				<>
					<Text wrap="truncate-start" dimColor>
						{now?.item ? `now: ${now.item.id.startsWith('@') ? itemName(now.task, now.item) : tilde(now.item.id)} (${humanKb(now.item.kb)})` : ' '}
					</Text>
					<Text wrap="truncate-end">
						cleaned <Text bold>~{humanKb(kbOf(runItems.current.filter(i => i.status === 'ok')))}</Text> of ~{humanKb(kbOf(runItems.current))} · free space <Text bold>{signedKb(measured)}</Text>
						<Text dimColor> (sizes from the scan; free space can come later: Time Machine snapshots, Trash, APFS)</Text>
					</Text>
				</>
			)}
			<Box flexDirection="column" height={logHeight + 1} flexShrink={0} borderStyle="single" borderLeft={false} borderRight={false} borderBottom={false} borderColor="gray">
				{logLines.map((l, n) => (
					<Text key={n} wrap="truncate-end" color={l.includes('!') ? 'red' : l.startsWith('→') || l.startsWith('==') ? 'cyan' : undefined} bold={l.startsWith('→')}>{l.replaceAll(HOME, '~')}</Text>
				))}
			</Box>
			{phase === 'finished' ? (
				<Box flexDirection="column" alignItems="center" flexShrink={0} borderStyle="double" borderColor={doneColor}>
					<Box flexDirection="column" width={Math.min(110, columns - 10)} marginBottom={1}>
						{stat('Items', <>{countItems(runItems.current.length)} selected · <Text color="green">{count('ok')} {engine.dryRun ? 'would be cleaned' : 'cleaned'}</Text>{count('err') ? <Text color="red"> · {count('err')} failed</Text> : ''}{count('interrupted') ? <Text color="red"> · {count('interrupted')} interrupted (may be partly cleaned)</Text> : ''}{skipped ? <Text color="yellow"> · {skipped} skipped</Text> : ''}</>)}
						{stat(engine.dryRun ? 'Would clean' : 'Cleaned', <><Text bold>~{humanKb(kbOf(runItems.current.filter(i => i.status === 'ok')))}</Text><Text dimColor> (sizes from the scan; ~{humanKb(kbOf(runItems.current))} selected in total)</Text></>)}
						{stat('Free space', engine.dryRun ? <Text dimColor>unchanged: dry run</Text> : <><Text bold color={measured >= 0.5 * kbOf(runItems.current.filter(i => i.status === 'ok')) ? 'green' : 'yellow'}>{signedKb(measured)}</Text><Text dimColor> ({humanKb(engine.freeAtRun)} → {humanKb(engine.freeNow)})</Text>{engine.notFreeKb !== null ? <Text color="yellow"> · ~{humanKb(engine.notFreeKb)} not free yet</Text> : null}</>)}
						{engine.why.length ? stat('Why less', <Text color="yellow">{engine.why[0]}</Text>, 2) : null}
						{stat('Time', `${duration}${engine.why.length > 1 ? ` · ${engine.why.length - 1} more reason${engine.why.length > 2 ? 's' : ''} in the log and report` : ''}`)}
					</Box>
					{engine.reportFile
						? <Text wrap="truncate-start">The report is saved in <Text bold>{tilde(engine.reportFile)}</Text></Text>
						: <Text color="red">The report could not be saved (see the log)</Text>}
					{engine.planFile ? <Text wrap="truncate-end">Plan <Text bold>{engine.planId}</Text>: run exactly these items with <Text color="magenta">tmpura clean --plan {engine.planId}</Text></Text> : null}
					{engine.sudo.length ? <Text color="yellow" wrap="truncate-end">{engine.sudo.length === 1 ? '1 command needs sudo: run it yourself, the report lists it with a warning' : `${engine.sudo.length} commands need sudo: run them yourself, the report lists them with warnings`}</Text> : null}
					<Box>
						{actionButton('ok', '     OK     ')}
						<Text>    </Text>
						{actionButton('report', ' Open report ')}
					</Box>
				</Box>
			) : null}
		</>
	) : detail && item ? (
		<>
			<Text bold wrap="truncate-start">{item.manual ? <Text color="red">Careful: </Text> : null}{item.id.startsWith('@') || item.label ? itemName(task, item) : tilde(item.id)}{item.label && !item.id.startsWith('@') ? <Text dimColor> · {tilde(item.id)}</Text> : null}</Text>
			{item.detail ? <Text color={item.manual ? 'red' : undefined} wrap="wrap">{item.detail}</Text> : null}
			{item.inUse ? <Text color="yellow">in use by {item.inUse}: quit it to clean this item</Text> : null}
			{item.error ? <Text color={item.status === 'skipped' ? 'yellow' : 'red'} wrap="truncate-end">{item.status === 'skipped' || item.status === 'interrupted' ? item.status : 'error'}: {item.error}</Text> : null}
			{task.riskNote ? <Text color="yellow" wrap="truncate-end">risk: {task.riskNote}</Text> : null}
		</>
	) : runFocused ? (
		<>
			<Text bold>Run the cleanup</Text>
			<Text wrap="truncate-end">{selected.length ? `${countItems(selected.length)} in ${tasksOf(selected).length} tasks, ~${humanKb(kbOf(selected))}` : 'Nothing selected yet'}</Text>
			<Text dimColor wrap="truncate-end">Enter opens the confirmation · Ctrl+E runs from anywhere</Text>
		</>
	) : opt ? (
		<>
			<Text bold wrap="truncate-end">{opt.label || opt.id} <Text dimColor>· option of {task.title}</Text></Text>
			{task.riskNote ? <Text color="yellow" wrap="truncate-end">risk: {task.riskNote}</Text> : null}
			<Text dimColor wrap="truncate-end">Options run only when you select them (space); Ctrl+R never selects them, Ctrl+A does.</Text>
		</>
	) : task ? (
		<>
			<Text bold wrap="truncate-end">{task.title} <Text dimColor>[{task.id}]</Text></Text>
			{task.riskNote ? <Text color="yellow" wrap="truncate-end">risk: {task.riskNote}</Text> : null}
			{task.items.some(i => i.manual) ? <Text color="red" wrap="truncate-end">{countItems(task.items.filter(i => i.manual).length)} to pick by hand: gone for good or slow to get back. Enter lists them with the reasons.</Text> : null}
			{task.command ? <Text wrap="truncate-end">command: <Text color="magenta">{task.command}</Text></Text> : null}
			{task.items.some(i => i.inUse) ? <Text color="yellow" wrap="truncate-end">items in use by {task.items.find(i => i.inUse)!.inUse} are skipped; the rest can be cleaned</Text> : null}
			{task.error ? <Text color="red" wrap="truncate-end">error: {task.error}</Text> : null}
			{task.denied.length ? <Text color="yellow" wrap="wrap">no access to {task.denied.map(tilde).join(', ')}: allow your terminal in System Settings → Privacy & Security → Full Disk Access (see Analysis)</Text> : null}
			{task.items.some(i => i.refills) ? <Text dimColor wrap="truncate-end">↻ {task.items.every(i => i.refills) ? 'fills up again with use: the space is free only for a while' : 'some items fill up again with use; the rest stays free'}</Text> : null}
			{task.notes.map((n, k) => <Text key={k} dimColor wrap="truncate-end">{n}</Text>)}
		</>
	) : null;

	// ---------- progress (bottom) ----------
	let progress = {fraction: 0, label: ''};
	if (phase === 'scan') {
		const done = tasks.filter(t => t.state !== 'waiting' && t.state !== 'scanning').length;
		progress = {fraction: tasks.length ? done / tasks.length : 0, label: `${spin} Scanning ${done}/${tasks.length}`};
	} else if (runItems.current.length) {
		const done = runItems.current.filter(i => i.status !== 'pending').length;
		const errors = runItems.current.filter(i => i.status === 'err').length;
		progress = {
			fraction: estimate(runItems.current),
			label: `${phase === 'run' || phase === 'stop' ? `${spin} ${engine.stopping ? 'Stopping' : 'Cleaning'}` : 'Done'} ${done}/${runItems.current.length}` +
				`${errors ? ` · ${errors} failed` : ''} · cleaned ~${humanKb(kbOf(runItems.current.filter(i => i.status === 'ok')))} of ~${humanKb(kbOf(runItems.current))}`,
		};
	} else progress = {fraction: 0, label: 'Ready: select items, then press Ctrl+E to run'};
	const barWidth = Math.max(10, Math.floor(columns * 0.45));
	const full = Math.round(progress.fraction * barWidth);
	const progressLine = (
		<Box height={1} flexShrink={0}>
			<Text color="cyan">{'━'.repeat(full)}</Text>
			<Text dimColor>{'─'.repeat(barWidth - full)}</Text>
			<Text bold> ~{Math.floor(progress.fraction * 100)} % </Text>
			<Text wrap="truncate-end">{progress.label}</Text>
		</Box>
	);

	// ---------- footer ----------
	const keys = typing ? 'type to filter by name · Enter done · Esc clear'
		: phase === 'confirm' ? `Enter run · Esc cancel${thin ? ' · T thin Time Machine snapshots or not' : ''}`
		: phase === 'stop' ? 'Enter stop · Esc continue'
		: phase === 'run' ? '↑↓ PgUp PgDn scroll the log · Esc stop'
		: phase === 'finished' ? '←→ choose · Enter confirm · ↑↓ scroll the log · Esc OK'
		: tab === 'analysis' ? '↑↓ move · ←→ finding · PgUp PgDn page · Enter copy · r refresh · Tab cleanup · q quit'
		: detail ? '↑↓ move · space/x select · ^A all · ^R recommended · ^N none (shown items) · s sort · f size · d created · / name · ^E run · Esc back'
		: runFocused ? '↑ back to the list · Enter run · ^A all · ^R recommended · ^N none · r refresh · Tab analysis · q quit'
		: '↑↓ move · n/p section · space select · Enter items · h empty · ^A all · ^R recommended · ^N none · ^E run · r refresh · Tab analysis · q quit';
	const total = `selected ${selected.length} · ~${humanKb(selected.reduce((s, i) => s + (i.kb ?? 0), 0))}`;
	const footer = (
		<Box height={1} flexShrink={0}>
			<Box flexGrow={1} flexShrink={1}>
				<Text dimColor wrap="truncate-end">{keys}</Text>
			</Box>
			<Box flexShrink={0}>{flash ? <Text color="green" wrap="truncate-start"> {flash}</Text> : <Text bold color="cyan"> {total}</Text>}</Box>
		</Box>
	);

	// ---------- Run button (info panel, right) ----------
	const canRun = phase === 'idle' && selected.length > 0;
	const runButton = (
		<Box flexDirection="column" alignItems="center" flexShrink={0} marginLeft={2}>
			<Box borderStyle={runFocused ? 'bold' : 'round'} borderColor={runFocused ? 'green' : canRun ? 'green' : 'gray'}>
				<Text bold inverse={runFocused} color={canRun ? 'green' : 'gray'}>{'   Run (Ctrl+E)   '}</Text>
			</Box>
			<Text dimColor>{runFocused ? 'Enter to run' : '↓ below the list'}</Text>
		</Box>
	);

	// ---------- modals ----------
	const modal = (title: string, body: React.ReactNode, primary: string, secondary: string, color: string, bodyLines = 3) => {
		const width = Math.min(64, columns - 4);
		const height = 9 + bodyLines;
		return (
			<Box
				position="absolute"
				top={Math.max(0, Math.floor((rows - height) / 2))}
				left={Math.max(0, Math.floor((columns - width) / 2))}
				width={width}
				height={height}
				borderStyle="double"
				borderColor={color}
				backgroundColor="black"
				flexDirection="column"
				alignItems="center"
				paddingX={2}
			>
				<Text bold color={color}>{title}</Text>
				<Text> </Text>
				<Box flexDirection="column" alignItems="center" height={bodyLines}>{body}</Box>
				<Text> </Text>
				<Box borderStyle="round" borderColor={color} paddingX={5}>
					<Text bold color={color}>{primary}</Text>
				</Box>
				<Text dimColor>{secondary}</Text>
			</Box>
		);
	};
	const refill = refillKb(selected);
	const unknown = selected.filter(i => i.kb === null).length;
	const review = selected.filter(i => !i.recommended && !i.manual).length;
	const manual = selected.filter(i => i.manual);
	const manualShown = manual.slice(0, 6);
	const manualLines = manual.length ? 2 + manualShown.length + (manual.length > manualShown.length ? 1 : 0) : 0;
	const overlay = phase === 'confirm' ? modal(
		`Run cleanup${engine.dryRun ? ' (dry run: nothing is deleted)' : ''}`,
		<>
			<Text>{countItems(selected.length)} in {tasksOf(selected).length} tasks</Text>
			<Text>to clean <Text bold color="green">~{humanKb(kbOf(selected))}</Text>{unknown ? ` + ${unknown} command${unknown === 1 ? '' : 's'} of unknown size` : ''}</Text>
			{refill ? <Text>~{humanKb(kbOf(selected) - refill)} stays free, ~{humanKb(refill)} fills up again with use (↻)</Text> : null}
			{review ? <Text color="yellow">{countItems(review)} marked review</Text> : <Text> </Text>}
			{manual.length ? <>
				<Text> </Text>
				<Text bold color="red">Gone for good or slow to get back:</Text>
				{manualShown.map(i => <Text key={i.id} color="red" wrap="truncate-end">{itemName(tasksOf([i])[0], i)}</Text>)}
				{manual.length > manualShown.length ? <Text color="red">and {manual.length - manualShown.length} more</Text> : null}
			</> : null}
			{thin ? <>
				<Text> </Text>
				{thin.selected
					? <Text>Time Machine snapshots are thinned last, to free it now</Text>
					: <><Text color="yellow">Time Machine snapshots keep a copy: the space comes free</Text><Text color="yellow">as macOS removes them, usually within a day</Text></>}
				<Text dimColor>{thin.selected ? 'T: keep the snapshots' : 'T: thin them too, to free it now (local versions go)'}</Text>
			</> : null}
		</>,
		'Run (Enter)', 'Cancel (Esc)', manual.length ? 'red' : 'green', (thin ? (thin.selected ? 6 : 7) : 3) + (refill ? 1 : 0) + manualLines,
	) : phase === 'stop' ? modal(
		'Stop the cleanup?',
		<>
			<Text>The item in progress finishes first.</Text>
			<Text>The remaining {countItems(count('pending') - (now?.item?.status === 'pending' ? 1 : 0))} are skipped and stay</Text>
			<Text>selected, so you can run them later.</Text>
		</>,
		'Stop (Enter)', 'Continue (Esc)', 'yellow',
	) : null;

	return (
		<Box flexDirection="column" width={columns} height={rows}>
			{header}
			{tab === 'analysis' ? analysis : detail ? itemList : taskList}
			{infoHeight ? (
				<Box borderStyle="round" borderColor={runView ? 'cyan' : 'gray'} flexDirection="column" height={infoHeight} paddingX={1} overflow="hidden" flexShrink={0}>
					{runView ? info : (
						<Box>
							<Box flexDirection="column" flexGrow={1} flexShrink={1} overflow="hidden">{info}</Box>
							{runButton}
						</Box>
					)}
				</Box>
			) : null}
			{progressLine}
			{footer}
			{overlay}
		</Box>
	);
}
