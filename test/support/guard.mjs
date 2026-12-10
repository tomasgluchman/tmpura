// Preloaded into every tmpura child of the tests (node --import, after tsx). Exits with 99 before tmpura
// runs anything unless every path tmpura uses is inside the test case's folder and the staged package and
// the user's tasks folder hold only fixture scripts.

import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

const MARK = '# tmpura test fixture';
const {TMPURA_TEST_CASE: dir, TMPURA_TEST_PKG: pkg} = process.env;
const refuse = message => {
	process.stderr.write(`test guard: ${message}\n`);
	process.exit(99);
};

if (!dir || !pkg) refuse('TMPURA_TEST_CASE and TMPURA_TEST_PKG must be set');
const e = await import(pathToFileURL(join(pkg, 'src/engine.ts')).href);
const paths = {
	'homedir()': homedir(),
	ROOT: e.ROOT,
	CONFIG: e.CONFIG,
	LOG_DIR: e.LOG_DIR,
	REPORT_DIR: e.REPORT_DIR,
	'PATHS.userTasks': e.PATHS.userTasks,
	'PATHS.builtInTasks': e.PATHS.builtInTasks,
	'PATHS.lib': e.PATHS.lib,
};
for (const [name, path] of Object.entries(paths)) if (!path.startsWith(`${dir}/`)) refuse(`${name} is outside the case folder: ${path}`);

const scripts = [
	join(e.PATHS.lib, `analyze-${process.platform}.sh`),
	...[e.PATHS.builtInTasks, e.PATHS.userTasks].flatMap(d => (existsSync(d) ? readdirSync(d).filter(f => f.endsWith('.sh')).map(f => join(d, f)) : [])),
];
for (const file of scripts) if (!existsSync(file) || !readFileSync(file, 'utf8').startsWith(MARK)) refuse(`not a fixture script: ${file}`);
