// Restart advice (src/restart.ts): items in use, on_restart lines of tasks, and deleted files held open.
// pgrep, ps and "lsof +L1" are stubs in bin/, so the result does not depend on the apps of this machine.

import assert from 'node:assert/strict';
import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {makeCase, q} from './support/case.mjs';

const MB = 1024;
const print = lines => `printf '%s\\n' ${lines.map(q).join(' ')}`;
/** lsof -F lines of one open deleted file. */
const file = (inode, mb, access = ' ') => ['f3', `a${access}`, 'tREG', 'D0x1', `s${mb * MB * 1024}`, `i${inode}`];

function restartCase(t, {held = [], ps = [], pids = []}) {
	const c = makeCase(t);
	c.stub('lsof', `case " $* " in *" +L1 "*) ${held.length ? print(held) : ':'} ;; esac`);
	c.stub('ps', ps.length ? print(ps) : 'exit 1');
	c.stub('pgrep', pids.length ? print(pids) : 'exit 1');
	return c;
}
const advice = async c => {
	const r = await c.tmpura(['scan', '--json']);
	assert.equal(r.code, 0, r.stderr);
	return JSON.parse(r.stdout).restart;
};

test('deleted files held open: each file counts once, only when a restart of one app frees it', async t => {
	const c = restartCase(t, {
		held: [
			'p10', ...file(1, 300), ...file(1, 300),
			'p11', ...file(1, 300), ...file(2, 100), // file 1 is shared by two processes of the same app
			'p20', ...file(3, 250, 'u'), ...file(4, 900), // file 4 is also held by another app
			'p30', ...file(4, 900),
			'p40', ...file(5, 900), // a system process
			'p50', ...file(6, 199), // too small
		],
		ps: [
			'   10    02:05 /Users/me/.local/bin/tool', '   11 3-01:00:00 tool',
			'   20 05:00:00 /Applications/My App.app/Contents/Frameworks/My Helper.app/Contents/MacOS/My Helper',
			'   30    00:10 other', '   40    00:10 /System/Library/X.app/Contents/MacOS/X', '   50    00:10 small',
		],
	});
	const detail = 'deleted files it still holds open';
	assert.deepEqual(await advice(c), [
		{app: 'tool', action: 'restart', kb: 400 * MB, exact: true, detail, pids: [10, 11], runningSec: 3 * 86400 + 3600},
		{app: 'My App', action: 'restart', kb: 250 * MB, exact: false, detail, pids: [20], runningSec: 5 * 3600},
	]);
});

test('items in use and on_restart lines give advice per app, with rough sizes marked in the report', async t => {
	const c = restartCase(t, {pids: [77], ps: ['   77 1-00:00:00 /Applications/App.app/Contents/MacOS/App']});
	const item = (kb, rec, name, use) => `printf 'item\\t${kb}\\t${rec}\\t%s\\t${use}\\n' "$IN/${name}"`;
	c.task('one', {title: 'Cache one', blockedBy: 'some-app', blockedName: 'App', scan: [
		item(150 * MB, 'yes', 'a', 'App'), item(900 * MB, 'yes', 'free', ''), item(900 * MB, 'no', 'review', 'App'),
		`printf 'restart\\t${300 * MB}\\texact\\told versions\\n'`,
	].join('; ')});
	c.task('two', {title: 'Cache two', blockedBy: 'some-app', blockedName: 'App', scan: item(100 * MB, 'yes', 'b', 'App')});
	assert.deepEqual(await advice(c), [
		{app: 'App', action: 'restart', kb: 300 * MB, exact: true, detail: 'old versions', pids: [77], runningSec: 86400},
		{app: 'App', action: 'quit-and-clean', kb: 250 * MB, exact: false, detail: 'Cache one, Cache two', pids: [77], runningSec: 86400},
	]);
	const {stdout} = await c.tmpura(['--headless']);
	assert.match(stdout, /Quit or restart apps to free ~550 MB/);
	assert.match(stdout, / {2}300 MB {2}App: restart it \(old versions; running 1 day\)/);
	assert.match(stdout, /~250 MB {2}App: quit it, then scan and clean again \(Cache one, Cache two; running 1 day\)/);
});

test('cache_vscode: extension versions marked for removal are restart advice while VS Code runs, never items', async t => {
	const c = restartCase(t, {pids: [77]});
	c.builtIn('cache_vscode');
	const dir = join(c.home, '.vscode/extensions');
	for (const d of ['pub.ext-1.0.0', 'pub.ext-2.0.0', 'pub.kept-1.0.0']) {
		mkdirSync(join(dir, d), {recursive: true});
		writeFileSync(join(dir, d, 'main.js'), 'x'.repeat(8192));
	}
	writeFileSync(join(dir, '.obsolete'), JSON.stringify({'pub.ext-1.0.0': true, 'pub.gone-1.0.0': true, 'pub.kept-1.0.0': true}));
	writeFileSync(join(dir, 'extensions.json'), JSON.stringify([{relativeLocation: 'pub.ext-2.0.0'}, {relativeLocation: 'pub.kept-1.0.0'}]));
	const scan = async () => (await c.bash('cache_vscode', 'scan')).lines;
	assert.deepEqual(await scan(), [['restart', '8', 'exact', 'old extension versions']]);
	c.stub('pgrep', 'exit 1');
	assert.deepEqual(await scan(), [], 'VS Code is not running: it removes them at its next start anyway');
});

test('task test lists restart lines and rejects a malformed one', async t => {
	const c = restartCase(t, {});
	c.task('r', {scan: `printf 'restart\\t5\\trough\\told files\\n'; printf 'restart\\t5\\tmaybe\\told files\\n'`});
	const doc = JSON.parse((await c.tmpura(['task', 'test', join(c.pkg, 'tasks/r.sh'), '--json'])).stdout);
	assert.deepEqual(doc.scan.restart, [{kb: 5, exact: false, text: 'old files'}]);
	assert.deepEqual(doc.scan.invalidLines.map(l => l.line), [2]);
});
