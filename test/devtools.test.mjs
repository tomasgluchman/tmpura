// The developer tasks (package managers, Xcode, test browsers, language versions, AI models) in a HOME of
// their own, with fake tools in bin/: what each one offers, what it must keep, and what a run checks again.

import assert from 'node:assert/strict';
import {existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {test} from 'node:test';
import {makeCase, q} from './support/case.mjs';

/** A case with one built-in task; the tools it could call are stubs, so nothing real answers. */
function devCase(t, task) {
	const c = makeCase(t);
	c.builtIn(task);
	for (const k of ['NVM_DIR', 'PYENV_ROOT', 'RUSTUP_HOME', 'CARGO_HOME', 'GRADLE_USER_HOME', 'DENO_DIR', 'HF_HOME', 'HF_HUB_CACHE', 'BUN_INSTALL', 'BUN_INSTALL_CACHE_DIR']) delete c.env[k];
	const log = join(c.dir, 'tool-calls');
	const tool = (name, body = '') => c.stub(name, `echo "${name} $*" >>${q(log)}\n${body}`);
	for (const name of ['npm', 'pnpm', 'pip3', 'uv', 'bun', 'go', 'rustup', 'pyenv', 'ollama']) tool(name);
	for (const name of ['pgrep', 'lsof', 'curl', 'xcode-select']) c.stub(name, 'exit 1');
	const path = p => join(c.home, p);
	return {
		c, tool, path,
		/** Files of 8 kB; returns their paths. */
		files: (...names) => names.map(n => {
			mkdirSync(dirname(path(n)), {recursive: true});
			writeFileSync(path(n), 'x'.repeat(8192));
			return path(n);
		}),
		text: (name, text) => {
			mkdirSync(dirname(path(name)), {recursive: true});
			writeFileSync(path(name), text);
		},
		has: p => existsSync(path(p)),
		calls: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []),
		scan: async () => {
			const r = await c.bash(task, 'scan');
			assert.equal(r.code, 0, JSON.stringify(r.lines));
			return r.lines.map(([kind, kb, rec, id, use, label, detail]) => (kind === 'item' ? {id, kb, rec, use, label, detail} : {note: kb}));
		},
		run: async id => (await c.bash(task, 'run', {ids: [id]})).lines.at(-1),
	};
}
const brief = items => items.map(i => [i.id, i.rec]);

test('package_managers: one item per tool; Maven, Go modules and Yarn 2+ need a review', async t => {
	const d = devCase(t, 'package_managers');
	d.tool('pip3', `[ "$2" = dir ] && echo ${q(d.path('Library/Caches/pip'))}`);
	d.tool('uv', `[ "$2" = dir ] && echo ${q(d.path('.cache/uv'))}`);
	d.tool('go', `[ "$1" = env ] && echo ${q(d.path('go-dirs'))}/"$2"`);
	d.files('.npm/_cacache/a', 'Library/Caches/Yarn/v6/a', '.yarn/berry/cache/a.zip', 'Library/Caches/pip/a', '.cache/uv/a', '.bun/install/cache/a',
		'Library/Caches/deno/npm/a', 'go-dirs/GOCACHE/a', 'go-dirs/GOMODCACHE/a', '.cargo/registry/cache/a', '.gradle/caches/a', 'Library/Caches/CocoaPods/a', '.m2/repository/a',
		'Library/pnpm/store/a', 'Library/Caches/pypoetry/virtualenvs/a');
	assert.deepEqual(brief(await d.scan()), [
		['@@npm', 'yes'], ['@@pnpm', 'yes'], ['@@yarn', 'yes'], ['@@yarn-berry', 'no'], ['@@pip', 'yes'], ['@@uv', 'yes'], ['@@bun', 'yes'], ['@@deno', 'yes'],
		['@@go', 'yes'], ['@@go-modules', 'no'], ['@@cargo', 'yes'], ['@@gradle', 'yes'], ['@@cocoapods', 'yes'], ['@@maven', 'no'],
	]);
});

test('package_managers: a run cleans only its own folders; Deno app data and Cargo programs stay', async t => {
	const d = devCase(t, 'package_managers');
	d.files('Library/Caches/deno/npm/a', 'Library/Caches/deno/gen/a', 'Library/Caches/deno/location_data/x/kv.sqlite3', '.cargo/registry/src/a', '.cargo/registry/index/a', '.cargo/bin/tool', '.m2/repository/a', '.m2/settings.xml');
	assert.deepEqual(await d.run('@@deno'), ['ok', '@@deno']);
	assert.deepEqual([d.has('Library/Caches/deno/npm'), d.has('Library/Caches/deno/gen'), d.has('Library/Caches/deno/location_data/x/kv.sqlite3')], [false, false, true]);
	assert.deepEqual(await d.run('@@cargo'), ['ok', '@@cargo']);
	assert.deepEqual([d.has('.cargo/registry/src'), d.has('.cargo/registry/index/a'), d.has('.cargo/bin/tool')], [false, true, true]);
	assert.deepEqual(await d.run('@@maven'), ['ok', '@@maven']);
	assert.deepEqual([d.has('.m2/repository'), d.has('.m2/settings.xml')], [false, true]);
	for (const id of ['npm', 'pnpm', 'uv']) assert.deepEqual(await d.run(`@@${id}`), ['ok', `@@${id}`]);
	assert.deepEqual(d.calls(), ['npm cache clean --force', 'pnpm store prune', 'uv cache clean']);
	assert.equal((await d.run('@@nonsense'))[0], 'err');
});

test('package_managers: a cache whose tool is running is in use, in the scan and in the run', async t => {
	const d = devCase(t, 'package_managers');
	d.files('.cargo/registry/src/a', '.gradle/caches/a');
	d.c.stub('pgrep', 'case "$*" in "-x cargo"|*GradleDaemon*) echo 1 ;; *) exit 1 ;; esac');
	assert.deepEqual((await d.scan()).filter(i => i.use).map(i => [i.id, i.use]), [['@@cargo', 'cargo'], ['@@gradle', 'Gradle (gradle --stop ends it)']]);
	assert.deepEqual(await d.run('@@cargo'), ['skip', '@@cargo', 'in use by cargo']);
	assert.ok(d.has('.cargo/registry/src/a'));
});

test('xcode: build data, all but the newest device support, unavailable simulators; never archives', async t => {
	const d = devCase(t, 'xcode');
	d.files('Library/Developer/Xcode/DerivedData/App-abc/a', 'Library/Developer/Xcode/Archives/2026-01-01/App.xcarchive/a',
		'Library/Developer/Xcode/iOS DeviceSupport/17.0 (21A1)/a', 'Library/Developer/Xcode/iOS DeviceSupport/18.0 (22A1)/a', 'Library/Developer/Xcode/watchOS DeviceSupport/11.0/a');
	utimesSync(d.path('Library/Developer/Xcode/iOS DeviceSupport/17.0 (21A1)'), new Date('2025-01-01'), new Date('2025-01-01'));
	const gone = '11111111-2222-3333-4444-555555555555';
	d.files(`Library/Developer/CoreSimulator/Devices/${gone}/data`);
	const xcode = join(d.c.dir, 'Xcode');
	d.c.stub('xcode-select', `echo ${q(xcode)}`);
	d.tool('simctl', `[ "$1" = list ] && echo '    iPhone 8 (${gone}) (Shutdown) (unavailable, runtime profile not found)'; exit 0`);
	mkdirSync(join(xcode, 'usr/bin'), {recursive: true});
	writeFileSync(join(xcode, 'usr/bin/simctl'), readFileSync(join(d.c.bin, 'simctl')), {mode: 0o755});
	const dev = d.path('Library/Developer/Xcode');
	assert.deepEqual(brief(await d.scan()), [[`${dev}/DerivedData/App-abc`, 'yes'], [`${dev}/iOS DeviceSupport/17.0 (21A1)`, 'yes'], ['@@simulators', 'yes']]);
	assert.deepEqual(await d.run('@@simulators'), ['ok', '@@simulators']);
	assert.equal(d.calls().at(-1), 'simctl delete unavailable');
	d.c.stub('pgrep', 'echo 1');
	assert.ok((await d.scan()).every(i => i.use === 'Xcode'), 'nothing is touched while Xcode runs');
});

test('test_browsers: the newest and those a project needs stay; profiles are never offered', async t => {
	const d = devCase(t, 'test_browsers');
	const pw = 'Library/Caches/ms-playwright';
	d.files(...['chromium-900', 'chromium-1000', 'chromium-1100', 'chromium_headless_shell-900', 'mcp-chrome-1a2b', 'mcp-chrome-100'].map(n => `${pw}/${n}/a`),
		'.cache/puppeteer/chrome/mac_arm-99.0.1/a', '.cache/puppeteer/chrome/mac_arm-131.0.2/a', '.cache/puppeteer/chrome/mac-131.0.2/a',
		'Library/Caches/Cypress/9.7.0/a', 'Library/Caches/Cypress/14.0.0/a');
	d.text(`${pw}/.links/abc`, d.path('work/node_modules/playwright-core'));
	d.text(`${pw}/.links/gone`, d.path('deleted/node_modules/playwright-core'));
	d.text('work/node_modules/playwright-core/browsers.json', '{"browsers": [{"name": "chromium", "revision": "1000"}]}');
	assert.deepEqual(brief(await d.scan()), [`${pw}/chromium-900`, '.cache/puppeteer/chrome/mac_arm-99.0.1', 'Library/Caches/Cypress/9.7.0'].map(p => [d.path(p), 'yes']));
});

test('language_versions: Node by hand, with the project that needs it; never the default or the newest', async t => {
	const d = devCase(t, 'language_versions');
	for (const v of ['16.1.0', '18.2.0', '20.3.0', '22.4.0', '24.5.0']) d.files(`.nvm/versions/node/v${v}/bin/node`);
	d.files('.nvm/versions/node/v16.1.0/lib/node_modules/typescript/a', '.nvm/versions/node/v16.1.0/lib/node_modules/npm/a');
	d.text('.nvm/alias/default', 'lts/*\n');
	d.text('.nvm/alias/lts/*', 'lts/jod\n');
	d.text('.nvm/alias/lts/jod', 'v22.4.0\n');
	d.text('.nvm/alias/lts/iron', 'v20.3.0\n');
	d.text('work/app/.nvmrc', 'v18\n');
	d.text('work/other/.nvmrc', 'lts/iron\n');
	const items = await d.scan();
	assert.deepEqual(items.map(i => [i.label, i.rec]), [['Node 16.1.0 (nvm)', 'manual'], ['Node 18.2.0 (nvm)', 'manual'], ['Node 20.3.0 (nvm)', 'manual']]);
	assert.match(items[0].detail, /^not the default, and no .* global packages are lost: typescript; back with: nvm install 16\.1\.0$/);
	assert.match(items[1].detail, /^NEEDED: ~\/work\/app\/\.nvmrc asks for it/);
	assert.match(items[2].detail, /^NEEDED: ~\/work\/other\/\.nvmrc asks for it/);

	const [v16, v18] = items.map(i => i.id);
	d.text('.nvm/alias/default', '18\n');
	assert.deepEqual(await d.run(v18), ['skip', v18, "now nvm's default version"]);
	d.c.stub('lsof', 'echo 4242');
	assert.deepEqual(await d.run(v16), ['skip', v16, 'in use by a running program']);
	d.c.stub('lsof', 'exit 1');
	assert.deepEqual(await d.run(v16), ['ok', v16]);
	assert.deepEqual([d.has('.nvm/versions/node/v16.1.0'), d.has('.nvm/versions/node/v18.2.0')], [false, true]);

	d.text('.nvm/alias/default', 'v99\n');
	assert.match((await d.scan())[0].note, /default version is not clear/);
});

test('language_versions: Python names the virtual environments that are lost; Rust keeps default, active and overrides', async t => {
	const d = devCase(t, 'language_versions');
	for (const v of ['3.9.1', '3.10.2', '3.12.3', '3.13.0']) d.files(`.pyenv/versions/${v}/bin/python`);
	d.files('.pyenv/versions/3.9.1/envs/shop/bin/python');
	d.text('.pyenv/version', '3.12.3\n');
	for (const n of ['stable', 'nightly', '1.70.0', '1.80.0']) d.files(`.rustup/toolchains/${n}-aarch64-apple-darwin/bin/rustc`);
	d.tool('rustup', `case "$1 $2" in
  "toolchain list") printf '%s\\n' 'stable-aarch64-apple-darwin (active, default)' nightly-aarch64-apple-darwin 1.70.0-aarch64-apple-darwin 1.80.0-aarch64-apple-darwin ;;
  "override list") printf '/x/y\\t1.80.0-aarch64-apple-darwin\\n' ;; esac`);
	d.text('work/app/rust-toolchain.toml', '[toolchain]\nchannel = "1.70"\n');
	const items = await d.scan();
	assert.deepEqual(items.map(i => i.label), ['Python 3.10.2 (pyenv)', 'Python 3.9.1 (pyenv)', 'Rust nightly-aarch64-apple-darwin (rustup)', 'Rust 1.70.0-aarch64-apple-darwin (rustup)']);
	assert.ok(items.every(i => i.rec === 'manual'));
	assert.match(items[1].detail, /DELETES the virtual environments shop; every virtual environment made from it stops working/);
	assert.match(items[3].detail, /^NEEDED: ~\/work\/app\/rust-toolchain\.toml/);
	const id = '@@rust:nightly-aarch64-apple-darwin';
	assert.deepEqual(await d.run(id), ['ok', id]);
	assert.equal(d.calls().at(-1), 'rustup toolchain uninstall nightly-aarch64-apple-darwin');
	assert.equal((await d.run('@@rust:stable-aarch64-apple-darwin'))[2], 'now the default or active version');
});

/** A local Ollama that serves two models, one of them loaded. */
function ollama(d, listener = 'collama') {
	d.c.stub('lsof', `case "$*" in *TCP:11434*) echo ${listener} ;; *) exit 1 ;; esac`);
	const model = (name, size) => ({name, size, modified_at: '2026-03-04T05:06:07Z', details: {parameter_size: '8B', quantization_level: 'Q4_0'}});
	d.c.stub('curl', `case "$*" in
  *api/tags) echo ${q(JSON.stringify({models: [model('llama3:8b', 4096000), model('me/tuned:1', 2048000), model('big:cloud', 300)]}))} ;;
  *api/ps) echo ${q(JSON.stringify({models: [model('me/tuned:1', 1)]}))} ;;
  *) exit 7 ;; esac`);
}

test('ai_models: every model by hand, with its name, size and way back; loaded ones are in use', async t => {
	const d = devCase(t, 'ai_models');
	ollama(d);
	d.files('.cache/huggingface/hub/models--org--name--x/blobs/a', '.cache/huggingface/hub/datasets--org--data/blobs/a', '.cache/huggingface/token',
		'.lmstudio/models/pub/model-GGUF/a.gguf', 'Library/Application Support/Google/Chrome/OptGuideOnDeviceModel/1/a');
	const items = await d.scan();
	assert.deepEqual(items.map(i => [i.label, i.rec, i.use]), [
		['Ollama: llama3:8b (8B Q4_0)', 'manual', ''],
		['Ollama: me/tuned:1 (8B Q4_0)', 'manual', 'Ollama'],
		['Hugging Face: org/name/x', 'manual', ''],
		['Hugging Face: dataset org/data', 'manual', ''],
		['LM Studio: pub/model-GGUF', 'manual', ''],
		['Chrome: built-in AI model', 'no', ''],
	]);
	assert.equal(items[0].kb, '4000');
	assert.match(items[0].detail, /changed 2026-03-04; back with: ollama pull llama3:8b, unless you made it yourself/);
	assert.deepEqual(await d.run('@@ollama:llama3:8b'), ['ok', '@@ollama:llama3:8b']);
	assert.equal((await d.run('@@ollama:me/tuned:1'))[2], 'in use by Ollama');
	assert.equal((await d.run('@@ollama:other'))[2], 'no longer there');
	assert.deepEqual(d.calls(), ['ollama rm llama3:8b']);
	assert.equal((await d.run(items[2].id))[0], 'ok');
	assert.deepEqual([d.has('.cache/huggingface/hub/models--org--name--x'), d.has('.cache/huggingface/token')], [false, true]);
});

test('ai_models: port 11434 of another program (a tunnel, a container) is never used', async t => {
	const d = devCase(t, 'ai_models');
	ollama(d, 'cssh');
	assert.deepEqual(await d.scan(), []);
	assert.equal((await d.run('@@ollama:llama3:8b'))[2], 'Ollama is not running');
	assert.deepEqual(d.calls(), []);
});

test('cache_chrome: only Chrome, never Android Studio (its Local History is in there) or other Google apps', async t => {
	const d = devCase(t, 'cache_chrome');
	const g = 'Library/Caches/Google';
	d.files(`${g}/Chrome/a`, `${g}/Chrome Canary/a`, `${g}/AndroidStudio2026.1/LocalHistory/changes.storageData`, `${g}/ChromeRemoteDesktop/a`, `${g}/Other/a`);
	writeFileSync(d.path(`${g}/Chrome Notes`), 'a file');
	assert.deepEqual((await d.scan()).map(i => i.id).sort(), [d.path(`${g}/Chrome`), d.path(`${g}/Chrome Canary`)]);
});

const DAYS = 86400000;
const age = (days, ...paths) => paths.forEach(p => utimesSync(p, new Date(Date.now() - days * DAYS), new Date(Date.now() - days * DAYS)));

test('stale_node_modules: a change at any depth, or anywhere in the repository, keeps it', async t => {
	const d = devCase(t, 'stale_node_modules');
	/** A project whose files and folders are all 200 days old. */
	const project = (name, ...files) => {
		d.files(...files.map(f => `${name}/${f}`), `${name}/node_modules/x/new.js`);
		const all = new Set(files.flatMap(f => f.split('/').map((_, n, parts) => parts.slice(0, n + 1).join('/'))));
		age(200, ...[...all].map(f => d.path(`${name}/${f}`)), d.path(name));
	};
	project('p/old', 'src/ui/deep/b.ts');
	project('p/edited', 'src/ui/deep/b.ts');
	writeFileSync(d.path('p/edited/src/ui/deep/b.ts'), 'edited');
	project('mono', '.git/HEAD', 'a/index.js', 'b/src/index.js');
	d.files('mono/a/node_modules/x/i.js');
	age(200, d.path('mono/a'), d.path('mono'));
	const nm = p => d.path(`${p}/node_modules`);
	const found = async () => (await d.scan()).map(i => i.id).sort();
	assert.deepEqual(await found(), [nm('mono'), nm('mono/a'), nm('p/old')].sort());
	writeFileSync(d.path('mono/b/src/index.js'), 'edited');
	assert.deepEqual(await found(), [nm('p/old')], 'a change in package b keeps package a');
	writeFileSync(d.path('p/old/src/ui/deep/b.ts'), 'edited since the scan');
	assert.deepEqual(await d.run(nm('p/old')), ['skip', nm('p/old'), 'the project changed since the scan']);
	assert.ok(d.has('p/old/node_modules/x/new.js'));
});

/** A repository with a node_modules in a, b and at its top; everything else in it is 200 days old. */
function monorepo(t) {
	const d = devCase(t, 'stale_node_modules');
	const dirs = ['mono/a', 'mono/b', 'mono'];
	const files = ['mono/.git/HEAD', 'mono/a/old.js', 'mono/a/gone.js', 'mono/b/index.js'];
	d.files(...files, ...dirs.map(p => `${p}/node_modules/x/i.js`));
	age(200, ...[...files, 'mono/.git', ...dirs].map(d.path));
	return {
		d,
		dirs: dirs.map(p => d.path(`${p}/node_modules`)),
		run: async ids => (await d.c.bash('stale_node_modules', 'run', {ids})).lines.filter(l => l[0] !== 'start').map(l => l.slice(0, 2)),
		/** While the task deletes node_modules of package p, someone runs a command, before or after the real rm. */
		during: (p, before, after = ':') => d.c.stub('rm', `case "$*" in *${p}/node_modules) ${before}; PATH=/usr/bin:/bin rm "$@"; ${after} ;; *) PATH=/usr/bin:/bin exec rm "$@" ;; esac`),
	};
}

test('stale_node_modules: one run cleans every node_modules of a repository; an edit keeps the rest', async t => {
	const {d, dirs: [a, b, top], run} = monorepo(t);
	assert.deepEqual(await run([top, a, b]), [['ok', top], ['ok', a], ['ok', b]]);
	const again = monorepo(t);
	writeFileSync(again.d.path('mono/b/index.js'), 'edited');
	assert.deepEqual(await again.run([again.dirs[1]]), [['skip', again.dirs[1]]]);
	assert.deepEqual([d.has('mono/node_modules'), again.d.has('mono/b/node_modules')], [false, true]);
});

test('stale_node_modules: an old file renamed, removed or added during the cleanup keeps the other node_modules', async t => {
	const dir = 'cd "$HOME/mono/a"';
	for (const [what, p, before, after] of [
		['renamed', 'a', `(${dir}; mv old.js new.js)`],
		['renamed after the deletion', 'a', ':', `(${dir}; mv old.js new.js)`],
		['removed', 'a', `(${dir}; PATH=/bin:/usr/bin rm gone.js)`],
		['the package moved', 'a', ':', '(cd "$HOME/mono"; mv a c)'],
		['a cleaned package changed during the next deletion', 'b', `(${dir}; mv old.js new.js)`],
	]) {
		const {d, dirs: [a, b, top], run, during} = monorepo(t);
		during(p, before, after);
		const result = await run([a, b, top]);
		assert.deepEqual(result, p === 'a' ? [['ok', a], ['skip', b], ['skip', top]] : [['ok', a], ['ok', b], ['skip', top]], what);
		assert.equal(d.has('mono/a'), what !== 'the package moved', 'no file appears in the place of a moved folder');
	}
});

test('package_managers: old npm logs and npx packages are items of their own, and a plan cleans only those', async t => {
	const d = devCase(t, 'package_managers');
	const old = d.files('.npm/_logs/old.log', 'moved/_logs/old.log');
	d.files('.npm/_logs/new.log', '.npm/_npx/abc/package.json', '.npm/_npx/def/package.json');
	const npx = d.path('.npm/_npx/abc');
	age(40, ...old, npx);
	assert.deepEqual(brief(await d.scan()).sort(), [['@@pnpm', 'yes'], [old[0], 'yes'], [npx, 'yes']].sort());
	const plan = async () => {
		const r = await d.c.tmpura(['clean', '--select', '-', '--dry-run', '--json'], {input: JSON.stringify([old[0], npx].map(id => ({task: 'package_managers', id})))});
		return JSON.parse(r.stdout).id;
	};
	const run = async id => JSON.parse((await d.c.tmpura(['clean', '--plan', id, '--json'])).stdout).items.map(i => i.status);
	const id = await plan();
	d.tool('npm', `[ "$*" = "config get cache" ] && echo ${q(d.path('moved'))}`);
	assert.deepEqual(await run(id), ['skipped', 'skipped'], 'npm uses another cache now');
	assert.deepEqual([old[0], old[1], npx].map(existsSync), [true, true, true]);
	d.tool('npm');
	assert.deepEqual(await run(await plan()), ['ok', 'ok']);
	assert.deepEqual([old[0], old[1], npx, d.path('.npm/_logs/new.log'), d.path('.npm/_npx/def')].map(existsSync), [false, true, false, true, true]);
	const [log] = d.files('.npm/_logs/used.log');
	assert.deepEqual(await d.run(log), ['skip', log, 'used since the scan']);
});

test('downloads_old: an item that arrived now is not old, whatever date it carries', async t => {
	const d = devCase(t, 'downloads_old');
	const [zip, dmg, week, photo] = d.files('Downloads/unpacked', 'Downloads/new.dmg', 'Downloads/Old.DMG', 'Downloads/photo.jpg');
	d.files('Downloads/folder/a/new', 'Downloads/.hidden');
	age(400, zip, d.path('Downloads/folder/a'), d.path('Downloads/folder'), d.path('Downloads/.hidden'));
	age(10, week, photo);
	assert.deepEqual(await d.scan(), [], 'all of them arrived a moment ago');
	// A test cannot set the arrival time (ctime): a find without that condition leaves the date.
	d.c.stub('find', `a=(); skip=0
for x; do
  if [ "$x" = -ctime ]; then unset "a[\${#a[@]}-1]"; skip=1; continue; fi
  if [ $skip = 1 ]; then skip=0; continue; fi
  a+=("$x")
done
exec /usr/bin/find "\${a[@]}"`);
	assert.deepEqual((await d.scan()).map(i => i.id).sort(), [week, zip].sort());
	assert.ok(existsSync(dmg));
});

test('package_managers: sizes come from the folder the tool names; without an answer, from the usual one', async t => {
	const d = devCase(t, 'package_managers');
	d.files('moved/npm/_cacache/a', 'moved/npm/_cacache/b', '.npm/_cacache/a', 'moved/bun/a', '.bun/install/cache/a', '.bun/install/cache/b');
	const size = async id => Number((await d.scan()).find(i => i.id === id)?.kb ?? 0);
	const [npm, bun] = [await size('@@npm'), await size('@@bun')];
	d.tool('npm', `[ "$*" = "config get cache" ] && echo ${q(d.path('moved/npm'))}`);
	d.tool('bun', `[ "$*" = "pm cache" ] && echo ${q(d.path('moved/bun'))}`);
	assert.ok(await size('@@npm') > npm && await size('@@bun') < bun);
	d.tool('bun', 'echo "error: No package.json was found"; exit 1');
	assert.equal(await size('@@bun'), bun);
});

test('has: a tool in /usr/bin counts only when developer tools are installed (pip3 is a stub without them)', async t => {
	const c = makeCase(t);
	c.task('stub', {scan: 'if has env; then note yes; else note no; fi; if has own; then note own; fi'});
	c.stub('own', '');
	c.env.PATH = `${c.bin}:/usr/bin:/bin`;
	const notes = async () => (await c.bash('stub', 'scan')).lines.map(l => l[1]);
	c.stub('xcode-select', 'exit 2');
	assert.deepEqual(await notes(), ['no', 'own']);
	c.stub('xcode-select', 'echo /Library/Developer/CommandLineTools');
	assert.deepEqual(await notes(), ['yes', 'own']);
});
