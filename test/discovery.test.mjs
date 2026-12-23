import assert from 'node:assert/strict';
import { parseSkillMetadata, normalizeGitHubRemote, autoSkillPresentation, isDiscoverableName } from '../discovery.js';

const folded = parseSkillMetadata('\uFEFF---\r\nname: "slides-helper"\r\ndescription: >\r\n  自动生成演示。\r\n  保留排版。\r\nmetadata:\r\n  version: 2\r\n---\r\n# Ignored heading\r\n');
assert.deepEqual(folded, { name: 'slides-helper', description: '自动生成演示。 保留排版。', tagline: '自动生成演示' });
const fallback = parseSkillMetadata('# 新来的技能\n\n没有 frontmatter。');
assert.equal(fallback.name, '新来的技能');
assert.equal(fallback.description, '新来的技能');
assert.equal(parseSkillMetadata('---\nname: local-only\ndescription: "A quoted deck" # trailing comment\n---\n').description, 'A quoted deck');
assert.equal(parseSkillMetadata('---\nname: literal\ndescription: |\n  line one\n  line two\n---\n').description, 'line one line two');

assert.equal(normalizeGitHubRemote('https://github.com/owner/repo.git'), 'owner/repo');
assert.equal(normalizeGitHubRemote('https://www.github.com/owner/repo/'), 'owner/repo');
assert.equal(normalizeGitHubRemote('git@github.com:owner/repo.git'), 'owner/repo');
assert.equal(normalizeGitHubRemote('ssh://git@github.com:22/owner/repo.git'), 'owner/repo');
assert.equal(normalizeGitHubRemote('git://github.com/owner/repo.git'), 'owner/repo');
assert.equal(normalizeGitHubRemote('https://gitlab.com/owner/repo.git'), null);
assert.equal(normalizeGitHubRemote('https://github.com/owner/repo/tree/main'), null);
assert.equal(normalizeGitHubRemote('https://github.com/../repo'), null);

assert.equal(isDiscoverableName('new-skill'), true);
assert.equal(isDiscoverableName('中文技能'), true);
assert.equal(isDiscoverableName('.hidden'), false);
assert.equal(isDiscoverableName('../escape'), false);
assert.equal(isDiscoverableName('nested/skill'), false);
assert.equal(isDiscoverableName(''), false);
assert.equal(isDiscoverableName('a'.repeat(97)), false);
const a = autoSkillPresentation('new-skill'); const b = autoSkillPresentation('new-skill');
assert.deepEqual(a, b); assert.equal(a.glyph, 'N'); assert.match(a.accent, /^#[0-9a-f]{6}$/);
assert.equal(autoSkillPresentation('--alpha').glyph, 'A');

console.log('PASS discovery-metadata-git-normalization');
