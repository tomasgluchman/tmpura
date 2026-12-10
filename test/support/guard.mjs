// Preloaded into every tmpura child of the tests (node --import, after tsx). Exits with 99 before tmpura
// runs anything unless every path tmpura uses is inside the test case's folder, also after resolving
// symlinks, and the staged package and the user's tasks folder hold only fixture scripts.

import {spawnSync} from 'node:child_process';
import {existsSync, readdirSync, readFileSync, realpathSync} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import {dirname, join, relative} from 'node:path';
import {pathToFileURL} from 'node:url';

const MARK = '# tmpura test fixture';
const {TMPURA_TEST_CASE: dir, TMPURA_TEST_PKG: pkg} = process.env;
const refuse = message => {
	process.stderr.write(`test guard: ${message}\n`);
	process.exit(99);
};

/** The path with symlinks resolved, through its closest existing ancestor for one that does not exist yet. */
const physical = path => {
	let base = path;
	while (!existsSync(base)) base = dirname(base);
	return join(realpathSync(base), relative(base, path));
};
const inside = path => path.startsWith(`${dir}/`) && physical(path).startsWith(`${dir}/`);

if (!dir || !pkg) refuse('TMPURA_TEST_CASE and TMPURA_TEST_PKG must be set');
const e = await import(pathToFileURL(join(pkg, 'src/engine.ts')).href);
const paths = {
	'homedir()': homedir(),
	'tmpdir()': tmpdir(),
	ROOT: e.ROOT,
	CONFIG: e.CONFIG,
	LOG_DIR: e.LOG_DIR,
	REPORT_DIR: e.REPORT_DIR,
	'PATHS.userTasks': e.PATHS.userTasks,
	'PATHS.builtInTasks': e.PATHS.builtInTasks,
	'PATHS.lib': e.PATHS.lib,
};
for (const [name, path] of Object.entries(paths)) if (!inside(path)) refuse(`${name} leads outside the case folder: ${path} (${physical(path)})`);

const scripts = [
	join(e.PATHS.lib, 'task.sh'),
	join(e.PATHS.lib, `analyze-${process.platform}.sh`),
	...[e.PATHS.builtInTasks, e.PATHS.userTasks].flatMap(d => (existsSync(d) ? readdirSync(d).filter(f => f.endsWith('.sh')).map(f => join(d, f)) : [])),
];
for (const file of scripts) if (!inside(file)) refuse(`script outside the case folder: ${file}`);
for (const file of scripts.slice(1)) if (!existsSync(file) || !readFileSync(file, 'utf8').startsWith(MARK)) refuse(`not a fixture script: ${file}`);

// task.sh lets safe_rm also delete Chrome's copies in the macOS temp folder it gets from getconf: the case's
// bin/getconf knows none, so safe_rm can delete only under the case's HOME.
if (spawnSync('getconf', ['DARWIN_USER_TEMP_DIR']).stdout?.toString().trim()) refuse('getconf finds the real macOS temp folder: bin/getconf is not first on PATH');
