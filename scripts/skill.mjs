// The agent skill (skills/tmpura/SKILL.md) is AGENT_GUIDE.md with the frontmatter below: the guide stays the
// one source. `npm run skill` writes it; test/skill.test.mjs fails when the two differ.

import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

const ROOT = join(import.meta.dirname, '..');
export const SKILL_FILE = join(ROOT, 'skills/tmpura/SKILL.md');

const FRONTMATTER = `---
name: tmpura
description: Find what takes disk space on a Mac and clean it up safely with the tmpura CLI (caches, old versions, downloads, Time Machine snapshots). Use when the user asks why the disk is full, how to free up space, or to clean caches, and whenever they mention tmpura.
---

`;

export const skill = () => FRONTMATTER + readFileSync(join(ROOT, 'AGENT_GUIDE.md'), 'utf8');

if (process.argv[1] === import.meta.filename) writeFileSync(SKILL_FILE, skill());
