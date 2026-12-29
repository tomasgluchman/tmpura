// Run without UI (cron/launchd): scans and prints progress to stdout; with --run (or --dry-run) it also
// runs the items of the chosen level.

import {blockLines, Engine, humanKb, refillKb, killScripts, type Level, VERSION} from './engine.ts';
import {cachedUpdate} from './update.ts';

/**
 * Ctrl+C or kill during a run: the first one finishes the current item, the second ends it at once (it is
 * marked interrupted); both still write the report. A third one, or one outside a run, quits at once.
 * (Task scripts run in their own process groups, so the signal does not reach them.)
 * Returns a check: true if the run was cut short (exit code 130).
 */
export function stopOnSignal(engine: Engine) {
	let signals = 0;
	const onSignal = () => {
		signals++;
		if (engine.running && signals === 1) {
			engine.note('== interrupted: stopping after the current item (again to end it now) ==');
			return engine.stop();
		}
		if (engine.running && signals === 2) {
			engine.note('== interrupted again: ending the current item now, then the report (again to quit at once) ==');
			return killScripts();
		}
		killScripts();
		process.exit(130);
	};
	process.on('SIGINT', onSignal);
	process.on('SIGTERM', onSignal);
	return () => signals > 1;
}

export async function headless(level: Level, dryRun: boolean, run: boolean) {
	const engine = new Engine(() => {}, {dryRun, onLog: line => console.log(line)});
	const cutShort = stopOnSignal(engine);
	await engine.load();
	await Promise.all([engine.scan().then(() => engine.adviseRestart()), engine.analyze()]);

	for (const line of blockLines(engine.findings)) engine.note(line);
	engine.update = cachedUpdate(); // from the dashboard's last check: cron never goes to the network
	if (engine.update) engine.note(`· update available: tmpura ${engine.update} (you have ${VERSION}), run: tmpura upgrade`);
	for (const t of engine.tasks) {
		const busy = t.items.filter(i => i.inUse);
		if (busy.length) engine.note(`· ${t.title}: ${busy.length} item(s) skipped, in use by ${busy[0].inUse}`);
		if (t.error) engine.note(`! ${t.title}: ${t.error}`);
		if (t.denied.length) engine.note(`! ${t.title}: no access to ${t.denied.join(', ')} (allow Full Disk Access, see the finding above)`);
		for (const n of t.notes) engine.note(`· ${t.title}: ${n}`);
	}

	const origin = {via: 'headless', terminal: Boolean(process.stdin.isTTY), level} as const;
	if (run || dryRun) {
		engine.select(level);
		const selected = engine.selected();
		engine.note(`selected ${selected.length} item(s) (${level}), ~${humanKb(selected.reduce((s, i) => s + (i.kb ?? 0), 0))}${refillKb(selected) ? ` (~${humanKb(refillKb(selected))} of it caches that fill up again with use)` : ''}`);
		if (selected.length) await engine.run(origin);
		else engine.reportScan(origin);
	} else {
		engine.reportScan(origin);
		if (level !== 'none') console.error(`tmpura: scanned only, nothing cleaned. To clean: tmpura --headless --run${level === 'recommended' ? '' : ` --level ${level}`}`);
	}

	const open = engine.tasks.filter(t => t.items.some(i => i.status === 'pending' && !i.inUse));
	if (open.length) engine.note(`left for review: ${open.map(t => t.id).join(', ')}`);
	if (cutShort()) return 130;
	// A cron job has no other record of what was cleaned.
	if (!engine.reportFile) console.error('tmpura: the report was not saved (see the output above)');
	// Failed or interrupted items and failed scans count: a scan that failed may have hidden what needed cleaning.
	const failed = engine.tasks.some(t => t.error || t.items.some(i => i.status === 'err' || i.status === 'interrupted'));
	return failed || !engine.reportFile ? 1 : 0;
}
