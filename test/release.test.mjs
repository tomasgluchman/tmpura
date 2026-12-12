// scripts/release.mjs in a scratch repo with a local origin; npm publish and gh are stubbed, npm version is real.

import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, test} from 'node:test';

const ROOT = join(import.meta.dirname, '..');
const REAL_NPM = execFileSync('which', ['npm'], {encoding: 'utf8'}).trim();
const dirs = [];
after(() => dirs.forEach(d => rmSync(d, {recursive: true, force: true})));

const CHANGELOG = '# Changelog\n\n## 0.5.0 (unreleased)\n\n- new thing\n\n## 0.4.0\n\n- old thing\n';

function setup(changelog = CHANGELOG) {
	const dir = mkdtempSync(join(tmpdir(), 'tmpura-release-'));
	dirs.push(dir);
	const work = join(dir, 'work'), bin = join(dir, 'bin'), log = join(dir, 'log');
	const git = (...args) => execFileSync('git', args, {cwd: work, encoding: 'utf8'}).trim();
	mkdirSync(work);
	for (const f of ['scripts/skill.mjs', 'AGENT_GUIDE.md', 'skills', '.claude-plugin']) cpSync(join(ROOT, f), join(work, f), {recursive: true});
	const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
	pkg.version = '0.4.0';
	pkg.scripts = {typecheck: 'true', test: 'true', skill: pkg.scripts.skill, version: pkg.scripts.version};
	writeFileSync(join(work, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
	const plugin = JSON.parse(readFileSync(join(work, '.claude-plugin/plugin.json'), 'utf8'));
	writeFileSync(join(work, '.claude-plugin/plugin.json'), JSON.stringify({...plugin, version: '0.4.0'}, null, 2) + '\n');
	writeFileSync(join(work, 'CHANGELOG.md'), changelog);
	execFileSync('git', ['init', '-q', '--bare', '-b', 'main', join(dir, 'origin.git')]);
	execFileSync('git', ['init', '-q', '-b', 'main', work]);
	for (const [k, v] of [['user.name', 'T'], ['user.email', 't@example.com'], ['commit.gpgsign', 'false'], ['tag.gpgsign', 'false']]) git('config', k, v);
	git('add', '-A'); git('commit', '-q', '-m', 'init');
	git('remote', 'add', 'origin', join(dir, 'origin.git')); git('push', '-q', '-u', 'origin', 'main');
	mkdirSync(bin);
	const stub = (name, body) => { writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`); chmodSync(join(bin, name), 0o755); };
	stub('npm', `case "$1" in
publish) echo publish >> '${log}'; touch '${dir}/published' ;;
view) [ -e '${dir}/published' ] && echo 0.5.0 ;;
*) exec '${REAL_NPM}' "$@" ;;
esac`);
	stub('gh', `case "$1 $2" in
"release view") [ -e '${dir}/released' ] ;;
"release create") shift 2; printf 'gh %s\\n' "$@" >> '${log}'; touch '${dir}/released' ;;
esac`);
	const release = (...args) => spawnSync('node', [join(ROOT, 'scripts/release.mjs'), ...args],
		{cwd: work, encoding: 'utf8', env: {...process.env, PATH: `${bin}:${process.env.PATH}`}});
	const logged = () => existsSync(log) ? readFileSync(log, 'utf8') : '';
	return {dir, work, git, release, logged};
}

test('release --prepare makes the release commit and tag and publishes nothing; release then publishes, pushes and is done', () => {
	const r = setup();
	const prep = r.release('--prepare');
	assert.equal(prep.status, 0, prep.stderr);
	assert.equal(r.git('log', '-1', '--format=%s'), 'chore: release 0.5.0');
	assert.equal(r.git('tag', '--points-at', 'HEAD'), 'v0.5.0');
	const version = f => JSON.parse(readFileSync(join(r.work, f), 'utf8')).version;
	assert.equal(version('package.json'), '0.5.0');
	assert.equal(version('.claude-plugin/plugin.json'), '0.5.0');
	assert.match(readFileSync(join(r.work, 'CHANGELOG.md'), 'utf8'), /^## 0\.5\.0\n/m);
	assert.equal(r.git('status', '--porcelain'), '');
	assert.equal(r.logged(), '');
	assert.notEqual(r.git('rev-parse', 'origin/main'), r.git('rev-parse', 'HEAD'));
	assert.match(prep.stdout, /npm run release/);

	const pub = r.release();
	assert.equal(pub.status, 0, pub.stderr);
	assert.match(r.logged(), /^publish$/m);
	assert.match(r.logged(), /^gh v0\.5\.0$/m);
	assert.match(r.logged(), /^gh - new thing$/m);
	assert.doesNotMatch(r.logged(), /old thing/);
	const origin = (...a) => execFileSync('git', ['-C', join(r.dir, 'origin.git'), ...a], {encoding: 'utf8'}).trim();
	assert.equal(origin('rev-parse', 'main'), r.git('rev-parse', 'HEAD'));
	assert.equal(origin('rev-parse', 'v0.5.0^{commit}'), r.git('rev-parse', 'HEAD'));

	const before = r.logged();
	const again = r.release();
	assert.equal(again.status, 0, again.stderr);
	assert.equal(r.logged(), before, 'a finished release is not published or announced again');
});

test('release refuses a dirty tree, a version not newer than package.json, a main behind origin, and a commit after the release', () => {
	const dirty = setup();
	writeFileSync(join(dirty.work, 'stray.txt'), 'x');
	assert.match(dirty.release('--prepare').stderr, /not clean/);

	const old = setup(CHANGELOG.replace('0.5.0 (unreleased)', '0.4.0 (unreleased)'));
	assert.match(old.release('--prepare').stderr, /not newer than 0\.4\.0/);

	const behind = setup();
	const other = join(behind.dir, 'other');
	execFileSync('git', ['clone', '-q', join(behind.dir, 'origin.git'), other]);
	execFileSync('git', ['-C', other, '-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'x']);
	execFileSync('git', ['-C', other, 'push', '-q']);
	assert.match(behind.release('--prepare').stderr, /behind origin\/main/);

	const moved = setup();
	assert.equal(moved.release('--prepare').status, 0);
	moved.git('commit', '-q', '--allow-empty', '-m', 'later');
	const res = moved.release();
	assert.equal(res.status, 1);
	assert.match(res.stderr, /not the release commit v0\.5\.0/);
	assert.equal(moved.logged(), '');

	for (const r of [dirty, old, behind]) assert.equal(r.logged(), '');
});
