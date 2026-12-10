// Update check: asks the npm registry for the latest version, at most once a day, and caches the answer.
// Only the dashboard checks on its own; headless runs (cron) never go to the network and read the cache.
// Automatic checks are off with "updateCheck": false in config.json, or TMPURA_NO_UPDATE_CHECK, NO_UPDATE_NOTIFIER or
// CI set. `tmpura update` and `tmpura upgrade` always check.

import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join, sep} from 'node:path';
import {settings} from './config.ts';
import {CONFIG, ROOT, VERSION} from './engine.ts';

const REGISTRY = 'https://registry.npmjs.org/tmpura/latest';
const DAY = 24 * 3600 * 1000;
const cacheFile = () => join(CONFIG, 'update.json');

export const autoCheckOff = () => Boolean(process.env.TMPURA_NO_UPDATE_CHECK || process.env.NO_UPDATE_NOTIFIER || process.env.CI) || !settings.updateCheck;

/** True when version a is newer than b (x.y.z); a pre-release such as 0.0.0-stage never counts. */
export const isNewer = (a: string, b: string) => {
	if (a.includes('-')) return false;
	const [x, y] = [a, b].map(v => v.split('-')[0].split('.').map(Number));
	for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
	return false;
};

const readCache = (): {checked: number; latest: string} | undefined => {
	try {
		return JSON.parse(readFileSync(cacheFile(), 'utf8'));
	} catch {
		return undefined;
	}
};

/** The newer version found by the last check, without going to the network; undefined when none or checks are off. */
export const cachedUpdate = () => {
	const latest = readCache()?.latest;
	return !autoCheckOff() && latest && isNewer(latest, VERSION) ? latest : undefined;
};

/** The latest version from the registry, or from the cache when checked within a day; undefined when offline. */
export async function fetchLatest(force = false): Promise<string | undefined> {
	const cache = readCache();
	if (!force && cache && Date.now() - cache.checked < DAY) return cache.latest;
	try {
		const res = await fetch(REGISTRY, {signal: AbortSignal.timeout(3000)});
		const {version} = res.ok ? ((await res.json()) as {version?: unknown}) : {};
		if (typeof version !== 'string') return undefined;
		mkdirSync(CONFIG, {recursive: true});
		writeFileSync(cacheFile(), JSON.stringify({checked: Date.now(), latest: version}));
		return version;
	} catch {
		return undefined;
	}
}

/** How this copy was installed; for npm, the prefix it was installed into (nvm has one per Node version). */
const install = () => {
	if (ROOT.includes(`${sep}_npx${sep}`)) return {kind: 'npx'} as const;
	if (existsSync(join(ROOT, '.git'))) return {kind: 'source'} as const;
	const suffix = join('lib', 'node_modules', 'tmpura');
	if (ROOT.endsWith(sep + suffix)) return {kind: 'npm', prefix: ROOT.slice(0, -suffix.length - 1)} as const;
	return {kind: 'other'} as const;
};

/** `tmpura update` (check and print how to update) and `tmpura upgrade` (also run it). Returns the exit code. */
export async function updateCommand(upgrade: boolean): Promise<number> {
	const latest = await fetchLatest(true);
	if (!latest) {
		console.error('Cannot reach the npm registry, try again later.');
		return 1;
	}
	if (!isNewer(latest, VERSION)) {
		console.log(`tmpura ${VERSION} is the latest version.`);
		return 0;
	}
	console.log(`tmpura ${latest} is available, you have ${VERSION}.`);
	const how = install();
	if (how.kind === 'npx') {
		console.log('npx picks up the latest version by itself: npx tmpura@latest');
		return 0;
	}
	if (how.kind !== 'npm') {
		console.log(how.kind === 'source'
			? `Installed from source; update it with: cd ${ROOT} && git pull && npm install`
			: 'Update it with the package manager that installed it.');
		return upgrade ? 1 : 0;
	}
	const args = ['install', '-g', '--prefix', how.prefix, 'tmpura@latest'];
	if (!upgrade) {
		console.log(`Update with: tmpura upgrade\n(it runs: npm ${args.join(' ')})`);
		return 0;
	}
	console.log(`Running: npm ${args.join(' ')}`);
	return spawnSync('npm', args, {stdio: 'inherit'}).status ?? 1;
}
