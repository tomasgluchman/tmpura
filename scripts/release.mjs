// `npm run release`: releases the version that the top heading of CHANGELOG.md names, `## X.Y.Z (unreleased)`.
// Prepare: checks, typecheck and tests, then the release commit and the tag vX.Y.Z (package.json, the plugin
// version, the changelog heading). Publish: npm publish (asks for the 2FA code), push main and the tag (this also
// updates the Claude Code plugin), then the GitHub release with the changelog section as notes. Steps already
// done are skipped, so running it again finishes a failed release. `--prepare` stops before publishing.

import {execFileSync} from 'node:child_process';
import {readFileSync, writeFileSync} from 'node:fs';

const fail = msg => { console.error(`release: ${msg}`); process.exit(1); };
const step = msg => console.log(`== ${msg}`);
const run = (cmd, args) => execFileSync(cmd, args, {stdio: 'inherit'});
const out = (cmd, args) => {
	try { return execFileSync(cmd, args, {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}).trim(); } catch { return null; }
};
const pkg = () => JSON.parse(readFileSync('package.json', 'utf8'));
const newer = (a, b) => {
	const [x, y] = [a, b].map(v => v.split('.').map(Number));
	const i = x.findIndex((n, k) => n !== y[k]);
	return i >= 0 && x[i] > y[i];
};

const changelog = readFileSync('CHANGELOG.md', 'utf8');
const top = changelog.match(/^## (.*)$/m)?.[1] ?? '';
const [, version, unreleased] = top.match(/^(\d+\.\d+\.\d+)( \(unreleased\))?$/) ?? fail(`the top heading of CHANGELOG.md is not "## X.Y.Z (unreleased)": "${top}"`);
const notes = changelog.split(/^## /m).find(s => s.startsWith(top)).replace(/^.*\n/, '').trim();
const tag = `v${version}`;

function check() {
	if (out('git', ['branch', '--show-current']) !== 'main') fail('not on main');
	if (out('git', ['status', '--porcelain'])) fail('the working tree is not clean');
}

function prepare() {
	check();
	if (!newer(version, pkg().version)) fail(`CHANGELOG.md names ${version}, not newer than ${pkg().version} in package.json`);
	if (!notes) fail(`the ${version} section of CHANGELOG.md is empty`);
	run('git', ['fetch', '-q', 'origin']);
	if (out('git', ['merge-base', '--is-ancestor', 'origin/main', 'HEAD']) === null) fail('main is behind origin/main: pull first');
	step('typecheck and tests');
	run('npm', ['run', '-s', 'typecheck']);
	run('npm', ['test']);
	step(`release commit and tag ${tag}`);
	writeFileSync('CHANGELOG.md', changelog.replace(`## ${top}`, `## ${version}`));
	run('npm', ['version', version, '--no-git-tag-version']); // its `version` script syncs and stages the plugin and skill
	run('git', ['add', '-u']);
	run('git', ['commit', '-q', '-m', `chore: release ${version}`]);
	run('git', ['tag', '-a', tag, '-m', version]);
}

function publish() {
	check();
	if (!(out('git', ['tag', '--points-at', 'HEAD']) ?? '').split('\n').includes(tag))
		fail(`HEAD is not the release commit ${tag}. To release, add "## X.Y.Z (unreleased)" to the top of CHANGELOG.md`);
	const name = pkg().name;
	if (out('npm', ['view', `${name}@${version}`, 'version']) === version) step(`npm: ${name}@${version} is published already`);
	else { step(`npm publish ${name}@${version}`); run('npm', ['publish']); }
	step(`push main and ${tag}`);
	run('git', ['push', '-q', '--follow-tags', 'origin', 'main']);
	if (out('gh', ['release', 'view', tag]) !== null) step(`GitHub release ${tag} exists already`);
	else { step(`GitHub release ${tag}`); run('gh', ['release', 'create', tag, '--title', tag, '--notes', notes]); }
	const latest = out('npm', ['view', name, 'version']);
	if (latest !== version) console.log(`note: npm shows ${latest} as the latest version; the registry can take a minute`);
	step(`released ${tag}`);
}

if (unreleased) {
	prepare();
	if (process.argv.includes('--prepare')) {
		console.log(`prepared ${tag}: run \`npm run release\` to publish it (asks for the npm 2FA code)`);
		process.exit(0);
	}
} else if (process.argv.includes('--prepare')) fail(`nothing to prepare: the top heading of CHANGELOG.md is "## ${top}", not "(unreleased)"`);
publish();
