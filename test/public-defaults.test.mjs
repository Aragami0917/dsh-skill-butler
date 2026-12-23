import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ButlerEngine, createEngine } from '../engine.js';

const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'skill-butler-public-defaults-'));
try {
  // A fresh installation has no author-specific inventory.
  let state = await createEngine({ homeDir: tmp }).getState();
  assert.equal(state.stats.total, 0);
  assert.deepEqual(state.skills, []);

  // A normal skill is discovered without editing a registry or restarting DSH.
  const skillDir = path.join(tmp, 'skills', 'generic-helper');
  await fsp.mkdir(skillDir, { recursive: true });
  await fsp.writeFile(path.join(skillDir, 'SKILL.md'), '---\nname: Generic Helper\ndescription: Works without a hard-coded registry.\n---\n', 'utf8');
  state = await createEngine({ homeDir: tmp }).getState();
  assert.deepEqual(state.skills.map((entry) => entry.id), ['generic-helper']);
  assert.equal(state.skills[0].title, 'Generic Helper');
  assert.equal(state.stats.total, 1);
  assert.equal(state.stats.ready, 1);

  // Optional machine-local recipes enrich known skills without shipping them
  // as defaults to every user.
  const localRegistry = {
    repos: { preset: { dir: 'generic-helper', location: 'skill', display: 'example/generic-helper', label: 'Example' } },
    skills: [{
      id: 'generic-helper', repo: 'preset', subdir: '', title: 'Local Curated Name',
      description: 'Local recipe.', tags: ['preset'], runtime: { type: 'none', label: 'No deps', short: 'Static' },
    }],
    transforms: {},
  };
  await fsp.writeFile(path.join(tmp, 'skill-butler', 'registry.json'), JSON.stringify(localRegistry), 'utf8');
  const local = new ButlerEngine({ homeDir: tmp });
  assert.equal(local.registry.skills.length, 1);
  state = await local.getState();
  assert.equal(state.skills[0].title, 'Local Curated Name');
  assert.equal(state.skills[0].autoDiscovered, undefined);
  console.log('PASS public-empty-default-and-optional-local-recipes');
} finally {
  await fsp.rm(tmp, { recursive: true, force: true });
}
