// The config file: <config folder>/config.json, the config folder being $XDG_CONFIG_HOME/tmpura or
// ~/.config/tmpura. Settings (all optional):
//   updateCheck  true | false (default true): the dashboard's daily update check
//   tasksDir     the folder of your own tasks (default <config folder>/tasks); ~ is expanded
// A missing file means the defaults. An invalid one (bad JSON, an unknown key, a wrong type) is reported
// with the file and the key, and tmpura runs with the defaults.

import {existsSync, readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {isAbsolute, join} from 'node:path';

export const CONFIG = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'tmpura');
export const CONFIG_FILE = join(CONFIG, 'config.json');

export interface Settings {
	updateCheck: boolean;
	tasksDir: string;
}

export const DEFAULTS: Settings = {updateCheck: true, tasksDir: join(CONFIG, 'tasks')};

const expand = (path: string) => (path === '~' ? homedir() : path.startsWith('~/') ? join(homedir(), path.slice(2)) : path);

/** The settings in effect, and the error that made tmpura fall back to the defaults ('' = none). */
export function readConfig(): {settings: Settings; error: string} {
	if (!existsSync(CONFIG_FILE)) return {settings: DEFAULTS, error: ''};
	const invalid = (why: string) => ({settings: DEFAULTS, error: `${CONFIG_FILE}: ${why}; using the defaults`});
	let data: unknown;
	try {
		data = JSON.parse(readFileSync(CONFIG_FILE, 'utf8'));
	} catch (e) {
		return invalid(`not valid JSON (${(e as Error).message})`);
	}
	if (typeof data !== 'object' || data === null || Array.isArray(data)) return invalid('must be a JSON object');
	const settings = {...DEFAULTS};
	for (const [key, value] of Object.entries(data)) {
		if (key === 'updateCheck') {
			if (typeof value !== 'boolean') return invalid('"updateCheck" must be true or false');
			settings.updateCheck = value;
		} else if (key === 'tasksDir') {
			if (typeof value !== 'string' || !isAbsolute(expand(value)))
				return invalid('"tasksDir" must be a path that is absolute or starts with ~/');
			settings.tasksDir = expand(value);
		} else return invalid(`unknown key "${key}" (known: updateCheck, tasksDir)`);
	}
	return {settings, error: ''};
}

export const {settings, error: configError} = readConfig();
