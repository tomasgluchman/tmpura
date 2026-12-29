// Child for tests that drive Engine.run directly (as the dashboard does): loads and scans the staged tasks,
// prints {"event":"scanned"}, waits for one stdin line {"select": [item ids]} or {"level", "only": [item ids]}
// (the item list's Ctrl+A and Ctrl+R; the test changes files meanwhile), runs the selected items and prints {"event":"done"} with the items and the report.
// With "then": a level, it selects that level after the run; "done" lists what is selected then.
// argv[2]: {"dryRun": boolean, "origin": Origin, "early": a level to select on every change during the scan}

import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {pathToFileURL} from 'node:url';

const {Engine} = await import(pathToFileURL(join(process.env.TMPURA_TEST_PKG, 'src/engine.ts')).href);
const {dryRun, origin, early} = JSON.parse(process.argv[2]);
const send = data => new Promise(done => process.stdout.write(`${JSON.stringify(data)}\n`, done));
const items = engine => engine.tasks.flatMap(t => t.items.map(i => ({task: t.id, id: i.id, inUse: i.inUse, status: i.status, selected: i.selected, error: i.error ?? null})));

let busy = false; // select() reports a change too
const engine = new Engine(() => {
	if (!early || busy) return;
	busy = true;
	engine.select(early);
	busy = false;
}, {dryRun});
await engine.load();
await engine.scan();
busy = true;
await send({event: 'scanned', items: items(engine)});
const {select, level, only, then} = JSON.parse((await createInterface({input: process.stdin})[Symbol.asyncIterator]().next()).value);
if (level) engine.select(level, only && engine.tasks.flatMap(t => t.items).filter(i => only.includes(i.id)));
else for (const t of engine.tasks) for (const i of t.items) i.selected = select.includes(i.id);
await engine.run(origin);
if (then) engine.select(then);
await send({event: 'done', items: items(engine), report: engine.reportFile});
process.exit(0);
