#!/usr/bin/env node
// tmpura — regular cleanup and maintenance for macOS.
//
// Usage:
//   tmpura                    dashboard: scan, pick items, watch progress; analysis tab
//   tmpura --headless [--run] [--level none|recommended|all]
//                              no UI (cron/launchd): scans and writes a report; with --run it also cleans
//                              the items up to the level (default recommended)
//   tmpura --dry-run          deletes nothing, shows what would be done (combines with the above, not with --run)
//   tmpura update | upgrade   check for a newer version and print how to update | also install it
//   tmpura scan | analyze | clean | reports | report | log | tasks | task test
//                              for scripts and agents (see cli.ts; JSON formats in JSON.md)
//
// Without a terminal (stdin or stdout is not a TTY) it always runs headless, and cleans only with --run.
// Log: ~/Library/Logs/tmpura/YYYY-MM-DD.log

import {render} from 'ink';
import {existsSync} from 'node:fs';
import {parseArgs} from 'node:util';
import {Dashboard} from './dashboard.tsx';
import {cli, UsageError} from './cli.ts';
import {CONFIG_FILE, configError, settings} from './config.ts';
import {Engine, killScripts, type Level, LEVELS, PATHS, PLAN_HOURS, VERSION} from './engine.ts';
import {headless} from './headless.ts';
import {updateCommand} from './update.ts';

const usage = (code: number) => {
	const text = [
		'usage: tmpura [--headless [--run]] [--level none|recommended|all] [--dry-run]',
		'       without a terminal it runs headless; headless cleans only with --run, otherwise it scans',
		'       and writes a report (--run --level all cleans every item, options included)',
		'       tmpura -v, --version',
		'       tmpura update     check for a newer version (the dashboard checks once a day;',
		'                         "updateCheck": false in the config file or TMPURA_NO_UPDATE_CHECK=1 turns that off)',
		'       tmpura upgrade    install the newer version (npm install -g)',
		'',
		'for scripts and agents (--json prints JSON on stdout, progress goes to stderr):',
		'       tmpura scan [--json]                    tasks, items and sizes per level',
		'       tmpura analyze [--json]                 analysis findings',
		'       tmpura clean --select <file|-> --dry-run [--json]',
		'                                               plan from a JSON list of {"task", "id"} items',
		`       tmpura clean --plan <id> [--json]       clean exactly the plan's items (valid for ${PLAN_HOURS} h)`,
		'       tmpura reports [--json]                 list the reports',
		'       tmpura report [<id>|--last] [--json]    print a report (default: the last one)',
		'       tmpura log [--date YYYY-MM-DD] [--json] print the daily log (default: today, UTC)',
		'       tmpura tasks [--json]                   built-in and your own tasks, with overrides',
		'       tmpura task test <file> [--json]        check a task file: syntax, meta, scan (never run)',
		'       exit codes: 0 ok, 1 something failed, 2 wrong usage, 3 plan refused (unknown, invalid, expired or its tasks changed), 130 cut short',
		'',
		`config file    ${CONFIG_FILE} (${configError ? 'invalid: the defaults are used' : existsSync(CONFIG_FILE) ? 'in effect' : 'none: the defaults'})`,
		`               updateCheck ${settings.updateCheck}, tasksDir ${settings.tasksDir}`,
		`your tasks     ${PATHS.userTasks}/*.sh (loaded at start; how to write one: ${PATHS.guide})`,
		`task base      ${PATHS.lib}/task.sh (TMPURA_LIB)`,
		`built-in tasks ${PATHS.builtInTasks}`,
		`logs, reports  ${PATHS.logs}`,
		`JSON formats   ${PATHS.json}`,
		`agent guide    ${PATHS.agentGuide} (for AI agents working with tmpura for you)`,
		`agent skill    ${PATHS.skill} (the same guide as an Agent Skill; README: Agents)`,
	].join('\n');
	(code ? console.error : console.log)(text);
	process.exit(code);
};

if (configError) console.error(`tmpura: ${configError}`);

let values, positionals;
try {
	({values, positionals} = parseArgs({
		allowPositionals: true,
		options: {
			headless: {type: 'boolean', default: false},
			run: {type: 'boolean', default: false},
			level: {type: 'string', default: 'recommended'},
			'dry-run': {type: 'boolean', default: false},
			json: {type: 'boolean', default: false},
			plan: {type: 'string'},
			select: {type: 'string'},
			last: {type: 'boolean', default: false},
			date: {type: 'string'},
			help: {type: 'boolean', short: 'h', default: false},
			version: {type: 'boolean', short: 'v', default: false},
		},
	}));
} catch {
	usage(2);
}
if (values!.help) usage(0);
if (values!.version) {
	console.log(VERSION);
	process.exit(0);
}
const [command, ...extra] = positionals!;
if (command === 'update' || command === 'upgrade') {
	if (extra.length) usage(2);
	process.exit(await updateCommand(command === 'upgrade'));
}
const v = values!;
if (['scan', 'analyze', 'clean', 'reports', 'report', 'log', 'tasks', 'task'].includes(command)) {
	if (v.headless || v.run || process.argv.some(a => a.startsWith('--level'))) usage(2);
	try {
		process.exit(await cli(command, extra, {json: v.json, dryRun: v['dry-run'], plan: v.plan, select: v.select, last: v.last, date: v.date}));
	} catch (e) {
		if (!(e instanceof UsageError)) throw e;
		console.error(`tmpura: ${e.message}`);
		usage(2);
	}
}
if (command || v.json || v.plan || v.select || v.last || v.date) usage(2);
if (!LEVELS.includes(v.level as Level)) usage(2);
const dryRun = v['dry-run'];
if (v.run && (!v.headless || dryRun)) {
	console.error('tmpura: --run needs --headless and does not combine with --dry-run');
	usage(2);
}

if (v.headless || !process.stdout.isTTY || !process.stdin.isTTY) {
	process.exit(await headless(v.level as Level, dryRun, v.run));
}

const engine = new Engine(() => {}, {dryRun});
// incrementalRendering rewrites only changed lines. Without it Ink erases and redraws the whole screen
// every frame, which flickers in terminals without synchronized output (e.g. Terminal.app).
// The kitty keyboard protocol, where the terminal supports it, reports Ctrl+Enter and Cmd+Enter.
// Ctrl+C is handled by the dashboard: during a run it asks to stop instead of leaving the cleanup running.
const app = render(<Dashboard engine={engine} />, {
	alternateScreen: true,
	exitOnCtrlC: false,
	incrementalRendering: true,
	kittyKeyboard: {mode: 'auto'},
});
await app.waitUntilExit();
killScripts(); // a scan or analysis still running
// The alternate screen disappears on exit, so print a summary to the terminal.
for (const line of engine.log.filter(l => l.startsWith('==') || l.startsWith('    !') || l.startsWith('    •'))) console.log(line);
process.exit(0);
