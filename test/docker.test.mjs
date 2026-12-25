// tasks/docker_images.sh against a fake docker: one option per old unused image, nothing on a remote Docker,
// and a run removes exactly the approved image, only while it is still unused.

import assert from 'node:assert/strict';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {makeCase, q} from './support/case.mjs';

const id = n => `sha256:${String(n).repeat(64)}`;
const daysAgo = n => new Date(Date.now() - n * 86400000).toISOString();

/** images: {id, tags, containers, size, created, tagged}; created and tagged in days ago, tagged undefined = not recorded. */
function dockerCase(t, images, host = 'unix:///var/run/docker.sock') {
	const c = makeCase(t);
	const s = join(c.dir, 'docker');
	mkdirSync(s);
	c.builtIn('docker_images');
	writeFileSync(join(s, 'used'), '');
	writeFileSync(join(s, 'df'), images.map(i => `${i.id} ${i.containers ?? 0} ${i.size}\n`).join(''));
	writeFileSync(join(s, 'dangling'), images.filter(i => !i.tags.length).map(i => `${i.id}\n`).join(''));
	for (const i of images) {
		writeFileSync(join(s, `${i.id}.tags`), `${i.tags.join('\n')}\n`);
		writeFileSync(join(s, `${i.id}.dates`), `"${daysAgo(i.created)}" "${i.tagged === undefined ? '0001-01-01T00:00:00Z' : daysAgo(i.tagged)}"\n`);
	}
	c.stub('docker', `S=${q(s)}
case "$1 \${2:-}" in
  "context inspect") echo ${q(host)} ;;
  "info ") ;;
  "image ls") cat "$S/dangling" ;;
  "system df") cat "$S/df" ;;
  "ps -aq") cat "$S/used" ;;
  "image inspect")
    img=\${!#}; [ -e "$S/$img.tags" ] || exit 1
    case "$*" in *RepoTags*) cat "$S/$img.tags" ;; *Created*) cat "$S/$img.dates" ;; esac ;;
  "image rm"|"image prune") echo "$*" >>"$S/calls" ;;
  *) echo "fake docker: unexpected $*" >&2; exit 1 ;;
esac`);
	return {
		s,
		scan: async () => {
			const r = await c.bash('docker_images', 'scan');
			assert.equal(r.code, 0);
			return r.lines.map(([, kb, rec, item, , label]) => [item, Number(kb), rec, label]);
		},
		run: async item => (await c.bash('docker_images', 'run', {ids: [item]})).lines.at(-1),
		calls: () => (existsSync(join(s, 'calls')) ? readFileSync(join(s, 'calls'), 'utf8').trim().split('\n') : []),
	};
}

test('docker_images: dangling images are the command, old unused ones an option each', async t => {
	const {scan} = dockerCase(t, [
		{id: id(1), tags: [], size: '1.024MB', created: 1},
		{id: id(2), tags: ['app:1', 'app:latest'], size: '2.048GB', created: 90, tagged: 60},
		{id: id(3), tags: ['used:1'], containers: 1, size: '1GB', created: 90, tagged: 60},
		{id: id(4), tags: ['pulled-recently:1'], size: '1GB', created: 400, tagged: 2},
		{id: id(5), tags: ['no-tag-time:1'], size: '512kB', created: 400},
		{id: id(6), tags: ['shared-only:1'], size: '0B', created: 400},
		{id: id(7), tags: ['unknown-use:1'], containers: 'N/A', size: '1GB', created: 400},
	]);
	assert.deepEqual(await scan(), [
		['@', 1000, 'yes', undefined],
		[`@image:${id(2)}`, 2000000, 'no', 'also app:1 and 1 more tag(s), unused and over 30 days old (docker image rm)'],
		[`@image:${id(5)}`, 500, 'no', 'also no-tag-time:1, unused and over 30 days old (docker image rm)'],
	]);
});

test('docker_images: no images, no items', async t => {
	assert.deepEqual(await dockerCase(t, []).scan(), []);
});

test('docker_images: a Docker on another machine is never scanned or cleaned', async t => {
	const {scan, run, calls} = dockerCase(t, [{id: id(1), tags: [], size: '1MB', created: 90}], 'ssh://me@server');
	assert.deepEqual(await scan(), []);
	assert.deepEqual(await run('@'), ['skip', '@', 'Docker is not running on this Mac']);
	assert.deepEqual(calls(), []);
});

test('docker_images: a run removes the approved image by its tags, and skips one that is used, gone or tagged again', async t => {
	const {s, run, calls} = dockerCase(t, [
		{id: id(2), tags: ['app:1', 'app:latest'], size: '1GB', created: 90, tagged: 60},
		{id: id(4), tags: ['again:1'], size: '1GB', created: 90, tagged: 0},
	]);
	const item = `@image:${id(2)}`;
	writeFileSync(join(s, 'used'), 'abc\n');
	assert.deepEqual(await run(item), ['skip', item, 'a container uses it now']);
	writeFileSync(join(s, 'used'), '');
	assert.equal((await run(`@image:${id(4)}`))[2], 'pulled or tagged again since the scan');
	assert.equal((await run(`@image:${id(9)}`))[2], 'no longer there');
	assert.deepEqual(calls(), []);
	assert.deepEqual(await run(item), ['ok', item]);
	assert.deepEqual(await run('@'), ['ok', '@']);
	assert.deepEqual(calls(), ['image rm app:1 app:latest', 'image prune -f']);
});
