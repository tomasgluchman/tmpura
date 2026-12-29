// tasks/brew_cleanup.sh against a fake brew: one option per unneeded formula, and a plan uninstalls exactly
// the formulae it names, each only while it is still unneeded and unused.

import assert from 'node:assert/strict';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {makeCase, outcomes, q} from './support/case.mjs';

/** A case with the real brew_cleanup task and a fake brew in bin/; brew.set(unneeded, uses) changes its state. */
function brewCase(t) {
	const c = makeCase(t);
	const s = join(c.dir, 'brew');
	mkdirSync(join(s, 'Cellar'), {recursive: true});
	c.builtIn('brew_cleanup');
	c.stub('brew', `S=${q(s)}
case "$1" in
  --cellar) echo "$S/Cellar" ;;
  autoremove)
    [ "\${2:-}" = --dry-run ] || { echo "autoremove" >>"$S/calls"; exit 0; }
    [ -s "$S/unneeded" ] && { echo "==> Would autoremove $(wc -l <"$S/unneeded" | tr -d ' ') unneeded formulae:"; cat "$S/unneeded"; }
    exit 0 ;;
  uses) cat "$S/uses-$3" 2>/dev/null; exit 0 ;;
  uninstall) echo "$*" >>"$S/calls" ;;
  cleanup)
    case " $* " in *" --dry-run "*) case "$*" in *--prune=all*) cat "$S/free-all" ;; *) cat "$S/free" ;; esac 2>/dev/null; exit 0 ;; esac
    echo "$*" >>"$S/calls" ;;
  *) echo "fake brew: unexpected $*" >&2; exit 1 ;;
esac`);
	const set = (unneeded, uses = {}) => {
		writeFileSync(join(s, 'unneeded'), unneeded.map(n => `${n}\n`).join(''));
		for (const n of unneeded) {
			mkdirSync(join(s, 'Cellar', n), {recursive: true});
			writeFileSync(join(s, 'Cellar', n, 'bin'), 'x'.repeat(8192));
		}
		for (const [n, users] of Object.entries(uses)) writeFileSync(join(s, `uses-${n}`), users.map(u => `${u}\n`).join(''));
	};
	const free = (basic, all) => {
		writeFileSync(join(s, 'free'), basic);
		writeFileSync(join(s, 'free-all'), all);
	};
	const wouldFree = size => `Would remove: /opt/x (${size})\n==> This operation would free approximately ${size} of disk space.\n`;
	free(wouldFree('1GB'), wouldFree('3GB'));
	const calls = () => (existsSync(join(s, 'calls')) ? readFileSync(join(s, 'calls'), 'utf8').split('\n').filter(Boolean) : []);
	const plan = async ids => {
		const dry = await c.tmpura(['clean', '--select', '-', '--dry-run', '--json'], {input: JSON.stringify(ids.map(id => ({task: 'brew_cleanup', id})))});
		assert.equal(dry.code, 0, dry.stderr);
		return JSON.parse(dry.stdout).id;
	};
	const run = async id => {
		const r = await c.tmpura(['clean', '--plan', id, '--json']);
		return {code: r.code, items: outcomes(JSON.parse(r.stdout).items)};
	};
	return {c, set, free, wouldFree, calls, plan, run};
}

test('brew_cleanup offers one option per unneeded formula, and none when there is none', async t => {
	const {c, set} = brewCase(t);
	const ids = async () => {
		const r = await c.tmpura(['scan', '--json']);
		assert.equal(r.code, 0, r.stderr);
		return JSON.parse(r.stdout).tasks.find(x => x.id === 'brew_cleanup').items.map(i => i.id).sort();
	};
	set([]);
	assert.deepEqual(await ids(), ['@', '@all']);
	set(['libfoo', 'libbar']);
	assert.deepEqual(await ids(), ['@', '@all', '@uninstall:libbar', '@uninstall:libfoo']);
});

test('a plan uninstalls only the formulae it names, even when brew now lists others', async t => {
	const {set, calls, plan, run} = brewCase(t);
	set(['liba', 'libb']);
	const id = await plan(['@uninstall:liba']);
	set(['liba', 'libc']); // libc became unneeded after the dry run
	const r = await run(id);
	assert.equal(r.code, 0);
	assert.deepEqual(r.items, {'@uninstall:liba': ['ok', null]});
	assert.deepEqual(calls(), ['uninstall --formula liba']);
});

test('a plan skips a formula the scan no longer finds or an installed formula uses', async t => {
	const {set, calls, plan, run} = brewCase(t);
	set(['liba', 'libb', 'libc'], {libb: ['tool']});
	const id = await plan(['@uninstall:liba', '@uninstall:libb']);
	set(['libb', 'libc'], {libb: ['tool']}); // liba was installed on request since the dry run
	const r = await run(id);
	assert.equal(r.code, 0);
	assert.deepEqual(r.items, {
		'@uninstall:liba': ['skipped', 'changed since plan: no longer found by the scan'],
		'@uninstall:libb': ['skipped', 'needed by tool, which is installed; offered again once that one is uninstalled'],
	});
	assert.deepEqual(calls(), []);
});

test('the run checks again that the formula is still unneeded (it may change after the scan)', async t => {
	const {c, set, calls} = brewCase(t);
	set(['liba']);
	set([]); // between the scan and the run
	const r = await c.bash('brew_cleanup', 'run', {ids: ['@uninstall:liba']});
	assert.deepEqual(r.lines.filter(([k]) => k !== 'start'), [['skip', '@uninstall:liba', 'no longer an unneeded dependency']]);
	assert.deepEqual(calls(), []);
});

test('a plan from 0.4 with the old @autoremove option runs nothing', async t => {
	const {c, set, calls, plan, run} = brewCase(t);
	set(['liba']);
	const id = await plan(['@uninstall:liba']);
	const file = join(c.reports, `tmpura-${id}.plan.json`);
	writeFileSync(file, readFileSync(file, 'utf8').replaceAll('@uninstall:liba', '@autoremove'));
	const r = await run(id);
	assert.deepEqual(r.items, {'@autoremove': ['skipped', 'changed since plan: no longer found by the scan']});
	assert.deepEqual(calls(), []);
});

test('brew_cleanup shows what brew says it would free; the option all of what it frees, counted once', async t => {
	const {c, set, free, wouldFree} = brewCase(t);
	set([]);
	const sizes = async () => (await c.bash('brew_cleanup', 'scan')).lines.map(([, kb, , id]) => [id, kb]);
	free(wouldFree('1.5GB'), wouldFree('2.5GB'));
	assert.deepEqual(await sizes(), [['@', '1464843'], ['@all', '2441406']]);
	const total = async ids => {
		const r = await c.tmpura(['clean', '--select', '-', '--dry-run', '--json'], {input: JSON.stringify(ids.map(id => ({task: 'brew_cleanup', id})))});
		return JSON.parse(r.stdout).summary.cleaned.expectedKb;
	};
	assert.deepEqual([await total(['@']), await total(['@all']), await total(['@', '@all'])], [1464843, 2441406, 2441406]);
	const doc = JSON.parse((await c.tmpura(['scan', '--json'])).stdout);
	assert.deepEqual(doc.tasks[0].items.map(i => [i.id, i.includes]).sort(), [['@', null], ['@all', '@']]);
	free(wouldFree('1GB'), wouldFree('1GB')); // the deep cleanup finds nothing more
	assert.deepEqual(await sizes(), [['@', '976562']]);
	free('', wouldFree('512.4MB')); // nothing old, only downloads
	assert.deepEqual(await sizes(), [['@all', '500390']]);
	free('', '');
	assert.deepEqual(await sizes(), []);
	free('Would remove: /opt/x\n', wouldFree('2GB')); // no size given: unknown, not 0
	assert.deepEqual(await sizes(), [['@', '-'], ['@all', '1953125']]);
});

test('a planned item that is gone: the report still counts the shared part of the sizes once', async t => {
	const {c, set, free, wouldFree, plan} = brewCase(t);
	set([]);
	const [one, two] = [976562, 1953125];
	const replay = async (basic, all) => {
		free(wouldFree('1GB'), wouldFree('2GB'));
		const id = await plan(['@', '@all']);
		free(basic, all);
		const {summary, items} = JSON.parse((await c.tmpura(['clean', '--plan', id, '--dry-run', '--json'])).stdout);
		return [summary.expectedKb, summary.cleaned.expectedKb, items.map(i => i.status).sort()];
	};
	assert.deepEqual(await replay(wouldFree('1GB'), wouldFree('1GB')), [two, one, ['ok', 'skipped']], 'the option is gone');
	assert.deepEqual(await replay('', wouldFree('2GB')), [two, two, ['ok', 'skipped']], 'the own item is gone');
});
