import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Public default: every installed skill is discovered from ~/.dsh/skills.
 * No author-specific skills or upstream repositories are bundled.
 *
 * Advanced users can add curated repositories, transforms and runtime recipes
 * in ~/.dsh/skill-butler/registry.json. This keeps optional integration presets
 * separate from the generic discovery experience for new installations.
 */
export const REGISTRY = Object.freeze({
  repos: Object.freeze({}),
  skills: Object.freeze([]),
  transforms: Object.freeze({}),
});

function validRegistry(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
    && value.repos && typeof value.repos === 'object' && !Array.isArray(value.repos)
    && Array.isArray(value.skills)
    && (!value.transforms || (typeof value.transforms === 'object' && !Array.isArray(value.transforms)));
}

/** Load an optional machine-local recipe file; invalid recipes never crash the Host. */
export function loadRegistry(homeDir) {
  const file = path.join(homeDir, 'skill-butler', 'registry.json');
  if (!existsSync(file)) return REGISTRY;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    if (!validRegistry(parsed)) throw new Error('expected { repos, skills, transforms? }');
    return { repos: parsed.repos, skills: parsed.skills, transforms: parsed.transforms || {} };
  } catch (error) {
    console.warn(`[dsh-skill-butler] 已忽略无效的本地配方 registry.json：${error?.message || error}`);
    return REGISTRY;
  }
}

export const SIDEBAR_ID = 'dsh-skill-butler';
export const ENDPOINTS = Object.freeze({
  state: '/dsh-skill-butler/state',
  api: '/dsh-skill-butler/api',
});
