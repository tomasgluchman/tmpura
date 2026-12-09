// Run without UI (cron/launchd): runs the items of the chosen level and prints progress to stdout.

import {type Block, Engine, humanKb, killScripts, type Level, VERSION} from './engine.ts';
import {cachedUpdate} from './update.ts';

/** Analysis findings as plain lines. */
export const blockLines = (blocks: Block[]) => blocks.flatMap(b => [
	`${b.level === 'warn' ? '!' : '•'} ${b.title}`,
	...b.bars.map(bar => `    ${bar.segments.map(x => `${x.label} ${humanKb(x.kb)}`).join(' · ')} (${bar.caption})`),
	...(b.command ? [`    $ ${b.command}`] : []),
	...b.rows.map(r => `    ${r.label}`),
]);

/**
 * Ctrl+C or kill: the first one finishes the current item and writes the report, a second one ends at once.
 * (Task scripts run in their own process groups, so the signal does not reach them.)
 */
export function stopOnSignal(engine: Engine) {
	let stopping = false;
	const onSignal = () => {
		if (engine.running && !stopping) {
			stopping = true;
			engine.note('== interrupted: stopping after the current item (again to quit now) ==');
			return engine.stop();
		}
		killScripts();
		process.exit(130);
	};
	process.on('SIGINT', onSignal);
	process.on('SIGTERM', onSignal);
}

export async function headless(level: Level, dryRun: boolean) {
	const engine = new Engine(() => {}, {dryRun, onLog: line => console.log(line)});
	stopOnSignal(engine);
	await engine.load();
	await Promise.all([engine.scan(), engine.analyze()]);

	for (const line of blockLines(engine.blocks)) engine.note(line);
	engine.update = cachedUpdate(); // from the dashboard's last check: cron never goes to the network
	if (engine.update) engine.note(`· update available: tmpura ${engine.update} (you have ${VERSION}), run: tmpura upgrade`);
	for (const t of engine.tasks) {
		const busy = t.items.filter(i => i.inUse);
		if (busy.length) engine.note(`· ${t.title}: ${busy.length} item(s) skipped, in use by ${busy[0].inUse}`);
		if (t.error) engine.note(`! ${t.title}: ${t.error}`);
		for (const n of t.notes) engine.note(`· ${t.title}: ${n}`);
	}

	engine.select(level);
	const selected = engine.selected();
	engine.note(`selected ${selected.length} item(s) (${level}), ~${humanKb(selected.reduce((s, i) => s + (i.kb ?? 0), 0))}`);
	if (selected.length) await engine.run({via: 'headless', terminal: Boolean(process.stdin.isTTY), level});

	const open = engine.tasks.filter(t => t.items.some(i => i.status === 'pending' && !i.inUse));
	if (open.length) engine.note(`left for review: ${open.map(t => t.id).join(', ')}`);
	// Failed items and failed scans both count: a scan that failed may have hidden what needed cleaning.
	return engine.tasks.some(t => t.error || t.items.some(i => i.status === 'err')) ? 1 : 0;
}
