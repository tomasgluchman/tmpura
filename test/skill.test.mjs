// The agent skill is the agent guide with frontmatter: one source (scripts/skill.mjs, `npm run skill`).

import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {SKILL_FILE, skill} from '../scripts/skill.mjs';

test('skills/tmpura/SKILL.md is AGENT_GUIDE.md with its frontmatter (run npm run skill after editing the guide)', () => {
	assert.equal(readFileSync(SKILL_FILE, 'utf8'), skill());
});

test('the npm package ships the skill', () => {
	const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
	assert.ok(pkg.files.includes('skills'));
});

test('the plugin has the version of the npm package (npm version updates it through npm run skill)', () => {
	const version = file => JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8')).version;
	assert.equal(version('../.claude-plugin/plugin.json'), version('../package.json'));
});
