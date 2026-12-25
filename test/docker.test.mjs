// tasks/docker.sh against a fake docker: one item per old unused image and old stopped container, picked by
// hand; nothing on a remote Docker; a run removes exactly the approved item, only while it is still unused.

import assert from 'node:assert/strict';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {makeCase, q} from './support/case.mjs';

const id = n => `sha256:${String(n).repeat(64)}`;
const daysAgo = n => new Date(Date.now() - n * 86400000).toISOString();
const NEVER = '0001-01-01T00:00:00Z';

/**
 * images: {id, tags, containers, size, created, tagged}; containers: {id, name, size, created, finished, state};
 * times in days ago, undefined = not recorded. cache: "<id> <in use><shared> <size>" lines.
 */
function dockerCase(t, {images = [], containers = [], cache = [], host = 'unix:///var/run/docker.sock'}) {
	const c = makeCase(t);
	const s = join(c.dir, 'docker');
	mkdirSync(s);
	c.builtIn('docker');
	const file = (name, text) => writeFileSync(join(s, name), text);
	const time = n => `"${n === undefined ? NEVER : daysAgo(n)}"`;
	file('used', '');
	file('df', [...images.map(i => `image ${i.id} ${i.containers ?? 0} ${i.size}`), ...cache.map(l => `cache ${l}`), ''].join('\n'));
	file('dangling', images.filter(i => !i.tags.length).map(i => `${i.id}\n`).join(''));
	file('stopped', containers.map(x => `${x.id}\t${x.name}\tapp:1\t${x.size} (virtual 5GB)\n`).join(''));
	for (const i of images) {
		file(`${i.id}.tags`, `${i.tags.join('\n')}\n`);
		file(`${i.id}.dates`, `${time(i.created)} ${time(i.tagged)}\n`);
	}
	for (const x of containers) {
		file(`${x.id}.dates`, `${time(x.created)} ${time(x.finished)}\n`);
		file(`${x.id}.state`, `${x.state ?? 'exited'}\n`);
	}
	c.stub('docker', `S=${q(s)}; last=\${!#}
case "$1 \${2:-}" in
  "context inspect") echo ${q(host)} ;;
  "context show") echo here ;;
  "info ") ;;
  "image ls") cat "$S/dangling" ;;
  "system df") cat "$S/df" ;;
  "ps -aq") cat "$S/used" ;;
  "ps -a") cat "$S/stopped" ;;
  "image inspect"|"container inspect")
    [ -e "$S/$last.dates" ] || exit 1
    case "$*" in *RepoTags*) cat "$S/$last.tags" ;; *Created*) cat "$S/$last.dates" ;; *Status*) cat "$S/$last.state" ;; esac ;;
  "builder prune") echo "$BUILDX_BUILDER: $*" >>"$S/calls" ;;
  "image rm"|"image prune"|"container rm") echo "$*" >>"$S/calls" ;;
  *) echo "fake docker: unexpected $*" >&2; exit 1 ;;
esac`);
	return {
		c, file,
		scan: async () => {
			const r = await c.bash('docker', 'scan');
			assert.equal(r.code, 0);
			return r.lines.map(([, kb, rec, item, , label, detail]) => ({id: item, kb: kb === '-' ? null : Number(kb), rec, label, detail}));
		},
		run: async item => (await c.bash('docker', 'run', {ids: [item]})).lines.at(-1),
		calls: () => (existsSync(join(s, 'calls')) ? readFileSync(join(s, 'calls'), 'utf8').trim().split('\n') : []),
	};
}

test('docker: leftovers and build cache are recommended, old unused images and containers only by hand', async t => {
	const {scan} = dockerCase(t, {
		images: [
			{id: id(1), tags: [], size: '1.024MB', created: 1},
			{id: id(2), tags: ['app:1', 'app:latest'], size: '2.048GB', created: 90, tagged: 60},
			{id: id(3), tags: ['used:1'], containers: 1, size: '1GB', created: 90, tagged: 60},
			{id: id(4), tags: ['pulled-recently:1'], size: '1GB', created: 400, tagged: 2},
			{id: id(5), tags: ['no-tag-time:1'], size: '512kB', created: 400},
			{id: id(6), tags: ['shared-only:1'], size: '0B', created: 400},
			{id: id(7), tags: ['unknown-use:1'], containers: 'N/A', size: '1GB', created: 400},
		],
		cache: ['a falsefalse 1.024MB', 'b truefalse 5GB', 'c falsetrue 5GB', 'd falsefalse 2.048MB'],
		containers: [
			{id: 'c1', name: 'old', size: '1.024MB', created: 90, finished: 45},
			{id: 'c2', name: 'recent', size: '1GB', created: 90, finished: 3},
			{id: 'c3', name: 'never-started', size: '0B', created: 60},
		],
	});
	const items = await scan();
	assert.deepEqual(items.map(i => [i.id, i.kb, i.rec, i.label]), [
		['@@dangling', 1000, 'yes', 'Untagged leftovers of builds and pulls (docker image prune)'],
		['@@build-cache', 3000, 'yes', 'Build cache (docker builder prune)'],
		[`@@image:${id(2)}`, 2000000, 'manual', 'Image app:1 and 1 more tag(s)'],
		[`@@image:${id(5)}`, 500, 'manual', 'Image no-tag-time:1'],
		['@@container:c1', 1000, 'manual', 'Stopped container old (image app:1)'],
		['@@container:c3', 1, 'manual', 'Stopped container never-started (image app:1)'],
	]);
	for (const i of items.filter(i => i.rec === 'manual')) assert.match(i.detail, /gone for good/);
});

test('docker: nothing there, no items', async t => {
	assert.deepEqual(await dockerCase(t, {}).scan(), []);
});

test('docker: a Docker on another machine is never scanned or cleaned', async t => {
	const {scan, run, calls} = dockerCase(t, {images: [{id: id(1), tags: [], size: '1MB', created: 90}], host: 'ssh://me@server'});
	assert.deepEqual(await scan(), []);
	assert.deepEqual(await run('@@dangling'), ['skip', '@@dangling', 'Docker is not running on this Mac']);
	assert.deepEqual(calls(), []);
});

test('docker: a run removes the approved item, and skips one that is used, gone, running or newer now', async t => {
	const {file, run, calls} = dockerCase(t, {
		images: [
			{id: id(2), tags: ['app:1', 'app:latest'], size: '1GB', created: 90, tagged: 60},
			{id: id(4), tags: ['again:1'], size: '1GB', created: 90, tagged: 0},
		],
		containers: [
			{id: 'c1', name: 'old', size: '1MB', created: 90, finished: 45},
			{id: 'c2', name: 'up', size: '1MB', created: 90, finished: 45, state: 'running'},
			{id: 'c3', name: 'ran', size: '1MB', created: 90, finished: 0},
		],
	});
	const image = `@@image:${id(2)}`;
	file('used', 'abc\n');
	assert.deepEqual(await run(image), ['skip', image, 'a container uses it now']);
	file('used', '');
	const skipped = async item => {
		const [kind, , reason] = await run(item);
		assert.equal(kind, 'skip');
		return reason;
	};
	assert.equal(await skipped(`@@image:${id(4)}`), 'pulled or tagged again since the scan');
	assert.equal(await skipped(`@@image:${id(9)}`), 'no longer there');
	assert.equal(await skipped('@@container:c2'), 'it is running now');
	assert.equal(await skipped('@@container:c3'), 'it ran again since the scan');
	assert.equal(await skipped('@@container:c9'), 'no longer there');
	assert.deepEqual(calls(), []);
	for (const item of [image, '@@container:c1', '@@dangling', '@@build-cache']) assert.deepEqual(await run(item), ['ok', item]);
	assert.deepEqual(calls(), ['image rm app:1 app:latest', 'container rm c1', 'image prune -f', 'here: builder prune -af']);
});
