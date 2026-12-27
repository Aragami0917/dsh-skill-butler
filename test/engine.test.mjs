import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { ButlerEngine } from '../engine.js';
import { ENDPOINTS, registerButlerRoutes } from '../index.js';

const GIT = existsSync('C:\\Program Files\\Git\\cmd\\git.exe') ? 'C:\\Program Files\\Git\\cmd\\git.exe' : 'git';
const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'skill-butler-test-'));
const git = (cwd, ...args) => execFileSync(GIT, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = async (file, value) => { await fsp.mkdir(path.dirname(file), { recursive: true }); await fsp.writeFile(file, value, 'utf8'); };
let passed = 0;
async function test(name, body) {
  const home = path.join(tmp, name);
  await fsp.mkdir(home, { recursive: true });
  await body(home);
  passed += 1;
  console.log(`PASS ${name}`);
}
const idleRuntime = { type: 'none', label: '静态', short: '无依赖' };
const skill = (id, repo, extra = {}) => ({ id, title: id, repo, subdir: '', location: 'source', tags: [], runtime: idleRuntime, ...extra });
const registry = (repos, skills, transforms = {}) => ({ repos, skills, transforms });
const fixtureRepos = (home, names) => Object.fromEntries(names.map((name) => [name, { dir: name, display: `fixture/${name}`, label: `Fixture ${name}` }]));

async function makeRemote(home, name, files = {}) {
  const remote = path.join(home, 'remote', `${name}.git`);
  const seed = path.join(home, 'seed', name);
  await fsp.mkdir(remote, { recursive: true });
  await fsp.mkdir(seed, { recursive: true });
  git(remote, 'init', '--bare');
  git(seed, 'init', '-b', 'main');
  git(seed, 'config', 'user.name', 'Butler Test');
  git(seed, 'config', 'user.email', 'butler@example.invalid');
  for (const [rel, value] of Object.entries(files)) await write(path.join(seed, rel), value);
  git(seed, 'add', '-A');
  git(seed, 'commit', '-m', 'initial fixture');
  git(seed, 'remote', 'add', 'origin', remote);
  git(seed, 'push', '-u', 'origin', 'main');
  return { remote, seed, files: { ...files } };
}
async function clone(remote, dest) {
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  git(path.dirname(dest), 'clone', '-q', '-b', 'main', remote, dest);
}
async function publish(fixture, changes, message = 'publish fixture update') {
  for (const [rel, value] of Object.entries(changes)) {
    await write(path.join(fixture.seed, rel), value);
    fixture.files[rel] = value;
  }
  git(fixture.seed, 'add', '-A');
  git(fixture.seed, 'commit', '-m', message);
  git(fixture.seed, 'push');
  return git(fixture.seed, 'rev-parse', 'HEAD');
}
function engine(home, reg, hooks = {}) {
  return new ButlerEngine({ homeDir: home, registry: reg, gitCommand: GIT, testHooks: hooks });
}

try {
  await test('source-update-deps-without-retained-backup', async (home) => {
    const id = 'source-fixture';
    const fixture = await makeRemote(home, 'source-proj', {
      'skills/source-fixture/SKILL.md': '---\nname: source-fixture\ndescription: v1\n---\n# v1\n',
      'skills/source-fixture/requirements.txt': 'demo-a==1.0\n',
      'unrelated.txt': 'outside the skill\n',
    });
    const repo = path.join(home, 'skill-sources', 'source-proj');
    await clone(fixture.remote, repo);
    await fsp.cp(path.join(repo, 'skills', 'source-fixture'), path.join(home, 'skills', id), { recursive: true });
    const reg = registry(fixtureRepos(home, ['source-proj']), [skill(id, 'source-proj', {
      subdir: 'skills/source-fixture', runtime: { type: 'pip', manifest: 'requirements.txt', label: 'Python', short: 'pip' },
    })]);
    const calls = [];
    const e = engine(home, reg, { runRuntime: async (ctx) => { calls.push(ctx); return { code: 0, stdout: '', stderr: '' }; } });
    await e.init();
    let state = await e.getState();
    assert.equal(state.stats.installed, 1);
    assert.equal(state.stats.ready, 1);
    const v1 = git(repo, 'rev-parse', 'HEAD');
    await publish(fixture, {
      'skills/source-fixture/SKILL.md': '---\nname: source-fixture\ndescription: v2\n---\n# v2\n',
      'skills/source-fixture/requirements.txt': 'demo-b==2.0\n',
    });
    const v2 = git(fixture.seed, 'rev-parse', 'HEAD');
    let job = e.startCheck([id]);
    assert.equal(job.status, 'queued');
    job = await e.waitForIdle();
    assert.equal(job.status, 'success', JSON.stringify({ results: job.results, logs: job.logs, error: job.error }));
    state = await e.getState();
    assert.equal(state.stats.updates, 1);
    assert.equal(state.skills[0].check.behind, 1);
    job = e.startUpdate([id]);
    assert.throws(() => e.startUpdate([id]), (error) => error.code === 'BUSY' && error.status === 409);
    job = await e.waitForIdle();
    assert.equal(job.status, 'success', JSON.stringify(job));
    assert.equal(job.results[0].status, 'updated');
    assert.equal(job.results[0].dependenciesUpdated, true);
    assert.equal(job.progress.done, 1);
    assert.equal(calls.length, 1);
    assert.match(calls[0].args.join(' '), /pip install -r requirements\.txt/);
    assert.match(await fsp.readFile(path.join(home, 'skills', id, 'SKILL.md'), 'utf8'), /# v2/);
    assert.match(await fsp.readFile(path.join(home, 'skills', id, 'requirements.txt'), 'utf8'), /demo-b/);
    assert.equal(git(repo, 'rev-parse', 'HEAD'), v2);
    assert.equal(existsSync(path.join(home, 'skills', id, '.git')), false);
    assert.equal(existsSync(path.join(repo, 'skills', 'source-fixture', '.git')), false);
    state = await e.getState();
    assert.equal(state.skills[0].deployedRev, v2);
    assert.equal(state.skills[0].runtime.state, 'ready');
    assert.equal(state.skills[0].backupCount, undefined);
    assert.equal(state.stats.updates, 0);
    assert.equal(state.stats.backups, undefined);
    assert.equal(existsSync(path.join(home, 'skill-butler', 'backups')), false);
    assert.deepEqual(await fsp.readdir(path.join(home, 'skill-butler', 'staging')), []);
    assert.equal(typeof e.startRollback, 'undefined');
    const persisted = JSON.parse(await fsp.readFile(path.join(home, 'skill-butler', 'state.json'), 'utf8'));
    assert.equal(persisted.version, 2);
    assert.equal(persisted.history, undefined);
    assert.ok(!JSON.stringify(persisted).includes('backupPath'));
  });

  await test('direct-git-stage-modules-no-backup-dirty', async (home) => {
    const id = 'direct-fixture';
    const fixture = await makeRemote(home, id, {
      'SKILL.md': '---\nname: direct-fixture\ndescription: v1\n---\n# v1\n',
      '.gitignore': 'node_modules/\n',
    });
    const installed = path.join(home, 'skills', id);
    await clone(fixture.remote, installed);
    await write(path.join(installed, 'node_modules/demo/index.js'), 'export default 1;\n');
    const reg = registry({ [id]: { dir: id, location: 'skill', display: 'fixture/direct', label: 'Fixture Direct' } }, [skill(id, id, { location: 'skill' })]);
    const e = engine(home, reg);
    await e.init();
    const v1 = git(installed, 'rev-parse', 'HEAD');
    const v2 = await publish(fixture, { 'SKILL.md': '---\nname: direct-fixture\ndescription: v2\n---\n# v2\n', 'new-file.txt': 'new\n' });
    let job = e.startCheck([id]);
    job = await e.waitForIdle();
    assert.equal(job.status, 'success', JSON.stringify({ results: job.results, logs: job.logs, error: job.error }));
    let state = await e.getState();
    assert.equal(state.skills[0].check.status, 'available');
    // Fetching for the check must not move the live checkout.
    assert.equal(git(installed, 'rev-parse', 'HEAD'), v1);
    job = e.startUpdate([id]);
    job = await e.waitForIdle();
    assert.equal(job.status, 'success', JSON.stringify({ results: job.results, logs: job.logs, error: job.error }));
    assert.equal(job.results[0].status, 'updated');
    assert.equal(git(installed, 'rev-parse', 'HEAD'), v2);
    assert.match(await fsp.readFile(path.join(installed, 'SKILL.md'), 'utf8'), /# v2/);
    assert.equal(existsSync(path.join(installed, 'node_modules', 'demo', 'index.js')), true);
    assert.equal(existsSync(path.join(installed, '.git')), true);
    state = await e.getState();
    assert.equal(state.skills[0].deployedRev, v2);
    assert.equal(state.skills[0].backupCount, undefined);
    assert.equal(existsSync(path.join(home, 'skill-butler', 'backups')), false);
    assert.deepEqual(await fsp.readdir(path.join(home, 'skill-butler', 'staging')), []);
    // A dirty live checkout must never be fast-forwarded or replaced.
    await fsp.writeFile(path.join(installed, 'SKILL.md'), 'local uncommitted work\n', 'utf8');
    const v3 = await publish(fixture, { 'SKILL.md': '---\nname: direct-fixture\ndescription: v3\n---\n# v3\n' });
    job = e.startCheck([id]);
    job = await e.waitForIdle();
    state = await e.getState();
    assert.equal(state.skills[0].check.status, 'blocked');
    assert.equal(state.skills[0].check.dirty, true);
    assert.equal(state.skills[0].check.latestRev, v3);
    job = e.startUpdate([id]);
    job = await e.waitForIdle();
    assert.equal(job.status, 'error');
    assert.equal(job.results[0].status, 'skipped');
    assert.equal(await fsp.readFile(path.join(installed, 'SKILL.md'), 'utf8'), 'local uncommitted work\n');
    assert.equal(git(installed, 'rev-parse', 'HEAD'), v2);
    state = await e.getState();
    assert.equal(state.skills[0].backupCount, undefined);
    assert.equal(existsSync(path.join(home, 'skill-butler', 'backups')), false, 'dirty update must not create a backup');
    assert.deepEqual(await fsp.readdir(path.join(home, 'skill-butler', 'staging')), []);
  });

  await test('shared-repo-partial-transforms', async (home) => {
    const a = 'a'; const b = 'b';
    const fixture = await makeRemote(home, 'shared-ppts', {
      'skills/a/SKILL.md': 'name: $OldA\n',
      'skills/a/pipeline.md': 'use $OldA and $OldB\n',
      'skills/b/SKILL.md': 'name: $OldB\n',
    });
    const repo = path.join(home, 'skill-sources', 'shared-ppts');
    await clone(fixture.remote, repo);
    await fsp.cp(path.join(repo, 'skills'), path.join(home, 'skills'), { recursive: true });
    const reg = registry(fixtureRepos(home, ['shared-ppts']), [
      skill(a, 'shared-ppts', { subdir: 'skills/a', title: 'A' }),
      skill(b, 'shared-ppts', { subdir: 'skills/b', title: 'B' }),
    ], {
      [a]: { replacements: [['$OldA', '$shared-a'], ['$OldB', '$shared-b']] },
      [b]: { replacements: [['$OldB', '$shared-b']] },
    });
    const e = engine(home, reg);
    await e.init();
    await publish(fixture, {
      'skills/a/SKILL.md': 'name: $OldA\nversion: 2\n',
      'skills/a/pipeline.md': 'use $OldA and $OldB\nversion: 2\n',
      'skills/b/SKILL.md': 'name: $OldB\nversion: 2\n',
    });
    let job = e.startCheck([a, b]);
    job = await e.waitForIdle();
    assert.equal(job.status, 'success', JSON.stringify({ results: job.results, logs: job.logs, error: job.error }));
    let state = await e.getState();
    assert.equal(state.stats.updates, 2);
    job = e.startUpdate([a]);
    job = await e.waitForIdle();
    assert.equal(job.status, 'success', JSON.stringify(job));
    assert.equal(job.results[0].status, 'updated');
    const aText = (await fsp.readFile(path.join(home, 'skills', a, 'SKILL.md'), 'utf8')).replace(/\r\n/g, '\n');
    assert.equal(aText, 'name: $shared-a\nversion: 2\n');
    assert.match(await fsp.readFile(path.join(home, 'skills', a, 'pipeline.md'), 'utf8'), /use \$shared-a and \$shared-b/);
    assert.match(await fsp.readFile(path.join(home, 'skills', b, 'SKILL.md'), 'utf8'), /^\s*name: \$OldB\r?\n$/);
    state = await e.getState();
    assert.equal(state.skills.find((s) => s.id === b).check.status, 'available');
    assert.equal(state.skills.find((s) => s.id === a).backupCount, undefined);
    assert.equal(state.skills.find((s) => s.id === b).backupCount, undefined);
    job = e.startUpdate([a, b]);
    job = await e.waitForIdle();
    assert.equal(job.status, 'success', JSON.stringify(job));
    assert.equal(job.results.find((r) => r.id === a).status, 'current');
    assert.equal(job.results.find((r) => r.id === b).status, 'updated');
    assert.equal((await fsp.readFile(path.join(home, 'skills', b, 'SKILL.md'), 'utf8')).replace(/\r\n/g, '\n'), 'name: $shared-b\nversion: 2\n');
    state = await e.getState();
    assert.equal(state.skills.find((s) => s.id === b).backupCount, undefined);
    assert.equal(existsSync(path.join(home, 'skill-butler', 'backups')), false);
    assert.deepEqual(await fsp.readdir(path.join(home, 'skill-butler', 'staging')), []);
    assert.equal((await fsp.readFile(path.join(home, 'skills', a, 'SKILL.md'), 'utf8')).replace(/\r\n/g, '\n'), 'name: $shared-a\nversion: 2\n');
  });

  await test('targeted-update-reuses-fresh-inspection', async (home) => {
    const alpha = 'target-alpha'; const beta = 'target-beta';
    const alphaFixture = await makeRemote(home, 'target-alpha', {
      'SKILL.md': '---\nname: Target Alpha\ndescription: v1\n---\n# Alpha v1\n',
    });
    const betaFixture = await makeRemote(home, 'target-beta', {
      'SKILL.md': '---\nname: Target Beta\ndescription: v1\n---\n# Beta v1\n',
    });
    for (const [id, fixture] of [[alpha, alphaFixture], [beta, betaFixture]]) {
      await clone(fixture.remote, path.join(home, 'skills', id));
    }
    const reg = registry({
      [alpha]: { dir: alpha, location: 'skill', display: 'fixture/target-alpha', label: 'Target Alpha' },
      [beta]: { dir: beta, location: 'skill', display: 'fixture/target-beta', label: 'Target Beta' },
    }, [
      skill(alpha, alpha, { location: 'skill', title: 'Target Alpha' }),
      skill(beta, beta, { location: 'skill', title: 'Target Beta' }),
    ]);
    const gitCommands = [];
    const e = engine(home, reg, { beforeExec: async ({ command, args }) => { gitCommands.push({ command, args }); } });
    await e.init();
    let job = e.startCheck([]);
    job = await e.waitForIdle();
    assert.equal(job.status, 'success', JSON.stringify({ results: job.results, logs: job.logs }));
    await publish(alphaFixture, { 'SKILL.md': '---\nname: Target Alpha\ndescription: v2\n---\n# Alpha v2\n' });
    job = e.startCheck([]);
    job = await e.waitForIdle();
    assert.equal(job.status, 'success', JSON.stringify({ results: job.results, logs: job.logs }));
    let state = await e.getState();
    assert.equal(state.stats.updates, 1);
    const checkedBefore = state.skills.find((entry) => entry.id === beta).check;
    const betaHead = git(path.join(home, 'skills', beta), 'rev-parse', 'HEAD');
    const betaText = await fsp.readFile(path.join(home, 'skills', beta, 'SKILL.md'), 'utf8');

    // The primary button sends only available ids; an empty API update has the
    // same targeted meaning and must not inspect current/local siblings.
    const clientSource = await fsp.readFile(new URL('../client.js', import.meta.url), 'utf8');
    assert.match(clientSource, /const updateIds = skills\.filter\(\(skill\) => skill\.check\?\.status === 'available'\)\.map\(\(skill\) => skill\.id\);/);
    assert.match(clientSource, /onClick: \(\) => act\('update', updateIds\)/);
    const commandWatermark = gitCommands.length;
    job = e.startUpdate([]);
    assert.equal(job.progress.total, 1, 'queued update should only count known available skills');
    job = await e.waitForIdle();
    assert.equal(job.status, 'success', JSON.stringify({ results: job.results, logs: job.logs }));
    assert.deepEqual(job.results.map(({ id, status }) => ({ id, status })), [{ id: alpha, status: 'updated' }]);
    assert.equal(job.progress.total, 1);
    assert.equal(job.progress.done, 1);
    const logText = job.logs.map((entry) => entry.text);
    assert.ok(!logText.some((text) => text.startsWith('开始检查')), 'fresh inspection should not be repeated');
    assert.ok(logText.some((text) => text.startsWith('定向更新：处理 1 个')));
    assert.ok(logText.some((text) => /^复用 \d+ 秒内的检查结果，直接准备更新，跳过重复的上游查询/.test(text)));
    assert.ok(!logText.some((text) => text.includes('Target Beta') || text.includes('fixture/target-beta')));
    const updateCommands = gitCommands.slice(commandWatermark);
    assert.ok(!updateCommands.some(({ args }) => args.includes('ls-remote') || args.includes('fetch')), 'queued update should reuse the advertised revisions without another remote lookup');
    state = await e.getState();
    assert.equal(state.stats.updates, 0);
    assert.equal(state.skills.find((entry) => entry.id === alpha).backupCount, undefined);
    assert.equal(state.skills.find((entry) => entry.id === beta).backupCount, undefined);
    assert.equal(existsSync(path.join(home, 'skill-butler', 'backups')), false);
    assert.deepEqual(await fsp.readdir(path.join(home, 'skill-butler', 'staging')), []);
    assert.deepEqual(state.skills.find((entry) => entry.id === beta).check, checkedBefore);
    assert.equal(git(path.join(home, 'skills', beta), 'rev-parse', 'HEAD'), betaHead);
    assert.equal(await fsp.readFile(path.join(home, 'skills', beta, 'SKILL.md'), 'utf8'), betaText);
  });

  await test('expired-inspection-is-refreshed-before-update', async (home) => {
    const id = 'stale-fixture';
    const fixture = await makeRemote(home, id, { 'SKILL.md': '---\nname: stale-fixture\ndescription: v1\n---\n' });
    await clone(fixture.remote, path.join(home, 'skills', id));
    const reg = registry({ [id]: { dir: id, location: 'skill', display: `fixture/${id}`, label: 'Stale Fixture' } }, [skill(id, id, { title: 'Stale Fixture', location: 'skill' })]);
    const e = engine(home, reg);
    await e.init();
    await publish(fixture, { 'SKILL.md': '---\nname: stale-fixture\ndescription: v2\n---\n' });
    let job = e.startCheck([id]);
    job = await e.waitForIdle();
    assert.equal(job.status, 'success', JSON.stringify({ results: job.results, logs: job.logs, error: job.error }));
    assert.equal((await e.getState()).skills[0].check.status, 'available');
    const stateFile = path.join(home, 'skill-butler', 'state.json');
    const persisted = JSON.parse(await fsp.readFile(stateFile, 'utf8'));
    persisted.lastCheck[id].checkedAt = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    await write(stateFile, JSON.stringify(persisted, null, 2));

    // A persisted snapshot older than the five-minute window must be checked
    // again rather than trusting a stale remote tip.
    const restarted = engine(home, reg);
    await restarted.init();
    job = restarted.startUpdate([]);
    job = await restarted.waitForIdle();
    assert.equal(job.status, 'success', JSON.stringify({ results: job.results, logs: job.logs, error: job.error }));
    assert.deepEqual(job.results.map(({ id: resultId, status }) => ({ id: resultId, status })), [{ id, status: 'updated' }]);
    const logText = job.logs.map((entry) => entry.text);
    assert.ok(logText.includes('开始检查 1 个技能的上游仓库…'));
    assert.ok(!logText.some((text) => text.startsWith('复用 ')));
    assert.match(await fsp.readFile(path.join(home, 'skills', id, 'SKILL.md'), 'utf8'), /description: v2/);
  });

  await test('check-is-bounded-parallel-and-keeps-result-order', async (home) => {
    const ids = Array.from({ length: 7 }, (_, index) => `parallel-${index}`);
    for (const id of ids) await write(path.join(home, 'skills', id, 'SKILL.md'), `---\nname: ${id}\n---\n`);
    const reg = registry(fixtureRepos(home, ids.map((id) => `repo-${id}`)), ids.map((id) => skill(id, `repo-${id}`)));
    let active = 0;
    let maxActive = 0;
    const delays = [70, 60, 50, 40, 30, 20, 10];
    const e = new ButlerEngine({
      homeDir: home, registry: reg, gitCommand: GIT, checkConcurrency: 3,
      testHooks: {
        inspectRepo: async (repo) => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          const index = ids.findIndex((id) => repo.repoName === `repo-${id}`);
          await new Promise((resolve) => setTimeout(resolve, delays[index]));
          active -= 1;
          const rev = 'a'.repeat(40);
          return { ok: true, repoName: repo.repoName, gitDir: repo.gitDir, location: repo.location, display: repo.display, label: repo.label, currentRev: rev, targetRev: rev, branch: 'main', remoteBranch: 'origin/main', ahead: 0, behind: 0, dirty: false, partialClone: true };
        },
      },
    });
    await e.init();
    let job = e.startCheck(ids);
    job = await e.waitForIdle();
    assert.equal(job.status, 'success', JSON.stringify(job));
    assert.equal(maxActive, 3, 'check should run no more than its configured worker count');
    assert.deepEqual(job.results.map((entry) => entry.id), ids, 'out-of-order responses must not reorder results');
    assert.equal(job.progress.done, ids.length);
    assert.equal(job.progress.total, ids.length);
    assert.equal((await e.getState()).stats.checked, ids.length);
  });

  await test('http-loopback-token-actions', async (home) => {
    const id = 'http-fixture';
    const fixture = await makeRemote(home, 'http-fixture', { 'SKILL.md': 'name: http\n' });
    const repo = path.join(home, 'skill-sources', 'http-fixture');
    await clone(fixture.remote, repo);
    await fsp.cp(repo, path.join(home, 'skills', id), { recursive: true });
    const reg = registry(fixtureRepos(home, ['http-fixture']), [skill(id, 'http-fixture')]);
    const e = engine(home, reg);
    const routes = new Map();
    const dispose = registerButlerRoutes({ register(route) { routes.set(route.path, route); return () => routes.delete(route.path); } }, { engine: e, token: 'test-secret-token' });
    const resource = routes.get(ENDPOINTS.state).resource;
    const handler = routes.get(ENDPOINTS.api).handler;
    assert.ok(resource && handler);
    const req = (fields) => ({ method: 'GET', headers: { host: '127.0.0.1:60179', ...(fields.headers || {}) }, ...fields });
    let result = await resource(req({ headers: { host: 'evil.example' } }));
    assert.equal(result.status, 403);
    result = await resource(req({ headers: { 'sec-fetch-site': 'cross-site' } }));
    assert.equal(result.status, 403);
    result = await resource(req({ headers: { 'sec-fetch-site': 'same-origin' } }));
    assert.equal(result.status, 200);
    const stateResponse = await result.json();
    assert.equal(stateResponse.token, 'test-secret-token');
    assert.equal(stateResponse.state.stats.installed, 1);
    const api = async (body, headers = {}, method = 'POST') => {
      const request = Readable.from([Buffer.from(typeof body === 'string' ? body : JSON.stringify(body || {}))]);
      request.method = method;
      request.headers = { host: '127.0.0.1:60179', origin: 'http://127.0.0.1:60179', 'sec-fetch-site': 'same-origin', 'x-skill-butler-token': 'test-secret-token', ...headers };
      let status; let text = '';
      await handler(request, { writeHead(code) { status = code; }, end(chunk) { text += chunk || ''; } });
      return { status, json: text ? JSON.parse(text) : null };
    };
    assert.equal((await api({ action: 'check' }, { origin: 'http://127.0.0.1:9999' })).status, 403);
    assert.equal((await api({ action: 'check' }, { 'x-skill-butler-token': 'wrong-secret' })).status, 403);
    assert.equal((await api({ action: 'check' }, { 'sec-fetch-site': 'cross-site' })).status, 403);
    assert.equal((await api({ action: 'check' }, {}, 'GET')).status, 405);
    assert.equal((await api('{broken')).status, 400);
    assert.equal((await api({ action: 'check', ids: 'not-array' })).status, 400);
    assert.equal((await api({ action: 'run-evil' })).status, 400);
    const started = await api({ action: 'check' });
    assert.equal(started.status, 202);
    assert.equal(started.json.ok, true);
    assert.equal(started.json.job.status, 'queued');
    assert.equal(started.json.token, undefined);
    const done = await e.waitForIdle();
    assert.equal(done.status, 'success');
    dispose();
    assert.equal(routes.size, 0);
  });

  await test('failed-activation-restores-old-version-without-backup', async (home) => {
    const id = 'swap-failure';
    const fixture = await makeRemote(home, id, {
      'SKILL.md': '---\nname: swap-failure\ndescription: v1\n---\n# v1\n',
      '.gitignore': 'node_modules/\n',
    });
    const installed = path.join(home, 'skills', id);
    await clone(fixture.remote, installed);
    await write(path.join(installed, 'node_modules/demo/index.js'), 'export default 1;\n');
    const reg = registry({ [id]: { dir: id, location: 'skill', display: 'fixture/swap-failure', label: 'Swap failure' } }, [skill(id, id, { location: 'skill' })]);
    let activationAttempts = 0;
    const e = engine(home, reg, {
      beforeStageActivate: async ({ installedDir, stageDir, previousDir }) => {
        activationAttempts += 1;
        assert.equal(installedDir, installed);
        assert.equal(existsSync(stageDir), true, 'new version must be fully staged before activation');
        assert.equal(existsSync(previousDir), true, 'old version must be held transiently during the swap');
        assert.equal(existsSync(installedDir), false, 'installed path is temporarily being swapped');
        throw new Error('simulated activation failure');
      },
    });
    await e.init();
    const v1 = git(installed, 'rev-parse', 'HEAD');
    const v2 = await publish(fixture, {
      'SKILL.md': '---\nname: swap-failure\ndescription: v2\n---\n# v2\n',
      'new-file.txt': 'new\n',
    });
    let job = e.startCheck([id]);
    job = await e.waitForIdle();
    assert.equal(job.status, 'success');
    assert.equal((await e.getState()).skills[0].check.status, 'available');
    job = e.startUpdate([id]);
    job = await e.waitForIdle();
    assert.equal(activationAttempts, 1);
    assert.equal(job.status, 'error');
    assert.equal(job.results[0].status, 'failed');
    assert.match(job.results[0].error, /simulated activation failure/);
    assert.equal(git(installed, 'rev-parse', 'HEAD'), v1);
    assert.match(await fsp.readFile(path.join(installed, 'SKILL.md'), 'utf8'), /# v1/);
    assert.equal(existsSync(path.join(installed, 'new-file.txt')), false);
    assert.equal(existsSync(path.join(installed, 'node_modules', 'demo', 'index.js')), true);
    const state = await e.getState();
    assert.equal(state.skills[0].deployedRev, v1);
    assert.equal(state.skills[0].backupCount, undefined);
    assert.equal(state.stats.backups, undefined);
    assert.equal(existsSync(path.join(home, 'skill-butler', 'backups')), false);
    assert.deepEqual(await fsp.readdir(path.join(home, 'skill-butler', 'staging')), []);
    assert.notEqual(git(installed, 'rev-parse', 'HEAD'), v2);
  });

  await test('legacy-backup-history-is-discarded-on-load', async (home) => {
    const dataDir = path.join(home, 'skill-butler');
    await write(path.join(dataDir, 'state.json'), JSON.stringify({
      version: 1, initializedAt: '2026-12-20T00:00:00.000Z', items: {}, lastCheck: {}, discovered: {}, activity: [],
      history: [{ id: 'old-skill', backupPath: path.join(dataDir, 'backups', 'old-skill', 'snapshot'), kind: 'update' }],
      lastJob: { status: 'success', type: 'update', progress: { done: 1, total: 1 }, logs: [], results: [] },
    }));
    await write(path.join(dataDir, 'backups', 'old-skill', 'snapshot', 'obsolete.txt'), 'legacy data');
    const e = engine(home, registry({}, []));
    await e.init();
    const state = await e.getState();
    assert.equal(state.product.version, JSON.parse(await fsp.readFile(new URL('../package.json', import.meta.url), 'utf8')).version);
    assert.equal(state.stats.backups, undefined);
    const persisted = JSON.parse(await fsp.readFile(path.join(dataDir, 'state.json'), 'utf8'));
    assert.equal(persisted.version, 2);
    assert.equal(persisted.history, undefined);
    assert.ok(!JSON.stringify(persisted).includes('backupPath'));
    // Loading never adds or removes directories under backups; the explicit
    // user-requested cleanup removes legacy snapshots, not an update path.
    assert.equal(await fsp.readFile(path.join(dataDir, 'backups', 'old-skill', 'snapshot', 'obsolete.txt'), 'utf8'), 'legacy data');
  });

  await test('auto-discovery-updates-new-github-skill', async (home) => {
    const fixture = await makeRemote(home, 'new-deck-upstream', {
      'SKILL.md': '---\nname: 新演示助手\ndescription: 自动发现并更新。\n---\n# 新演示助手\n',
      'notes.txt': 'v1\n',
    });
    await clone(fixture.remote, path.join(home, 'skills', 'new-deck'));
    const fakeGithub = 'https://github.com/fixture-org/new-deck.git';
    git(path.join(home, 'skills', 'new-deck'), 'remote', 'set-url', 'origin', fakeGithub);
    // Rewrite only this fixture's GitHub URL to its local bare remote. The
    // engine still sees a normal GitHub origin and uses its real Git pipeline.
    const localRemote = `file:///${fixture.remote.replace(/\\/g, '/')}`;
    const e = new ButlerEngine({
      homeDir: home, registry: registry({}, []), gitCommand: GIT,
      env: { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `url.${localRemote}.insteadOf`, GIT_CONFIG_VALUE_0: fakeGithub },
    });
    await e.init();
    let state = await e.getState();
    assert.equal(state.stats.total, 1); assert.equal(state.stats.installed, 1); assert.equal(state.stats.autoDiscovered, 1); assert.equal(state.stats.sources, 1);
    let discovered = state.skills[0];
    assert.equal(discovered.id, 'new-deck'); assert.equal(discovered.title, '新演示助手'); assert.equal(discovered.autoDiscovered, true);
    assert.equal(discovered.repoDisplay, 'fixture-org/new-deck'); assert.equal(discovered.runtime.state, 'ready'); assert.equal(discovered.check.status, 'unchecked');
    let job = e.startCheck([]);
    job = await e.waitForIdle();
    assert.equal(job.status, 'success', JSON.stringify({ results: job.results, logs: job.logs, error: job.error }));
    assert.equal(job.results.find((entry) => entry.id === 'new-deck').status, 'current');
    await publish(fixture, {
      'SKILL.md': '---\nname: 新演示助手\ndescription: 自动发现并更新。\n---\n# 新演示助手\n\n第二版\n',
      'notes.txt': 'v2\n',
      'added-by-upstream.txt': '新文件\n',
    });
    job = e.startCheck([]); job = await e.waitForIdle();
    assert.equal(job.status, 'success', JSON.stringify({ results: job.results, logs: job.logs }));
    assert.equal(job.results.find((entry) => entry.id === 'new-deck').status, 'available');
    state = await e.getState();
    assert.equal(state.stats.updates, 1); assert.equal(state.stats.ready, 1);
    job = e.startUpdate([]); job = await e.waitForIdle();
    assert.equal(job.status, 'success', JSON.stringify({ results: job.results, logs: job.logs, error: job.error }));
    assert.equal(job.results.find((entry) => entry.id === 'new-deck').status, 'updated');
    assert.match(await fsp.readFile(path.join(home, 'skills', 'new-deck', 'SKILL.md'), 'utf8'), /第二版/);
    assert.equal((await fsp.readFile(path.join(home, 'skills', 'new-deck', 'added-by-upstream.txt'), 'utf8')).replace(/\r\n/g, '\n'), '新文件\n');
    state = await e.getState();
    assert.equal(state.stats.updates, 0); assert.equal(state.skills[0].runtime.state, 'ready'); assert.equal(state.skills[0].backupCount, undefined);
    assert.equal(existsSync(path.join(home, 'skill-butler', 'backups')), false);
    assert.deepEqual(await fsp.readdir(path.join(home, 'skill-butler', 'staging')), []);
  });

  await test('auto-discovery-local-only-and-unmanaged-deps', async (home) => {
    await write(path.join(home, 'skills', 'local-notes', 'SKILL.md'), '# 我的笔记技能\n\n整理本地笔记。\n');
    await write(path.join(home, 'skills', 'local-notes', 'requirements.txt'), 'demo-pkg==1.0\n');
    await fsp.mkdir(path.join(home, 'skills', '.hidden'), { recursive: true });
    await write(path.join(home, 'skills', '.hidden', 'SKILL.md'), '# Hidden\n');
    const e = engine(home, registry({}, []));
    await e.init();
    let state = await e.getState();
    assert.deepEqual(state.skills.map((entry) => entry.id), ['local-notes']);
    let local = state.skills[0];
    assert.equal(local.title, '我的笔记技能'); assert.equal(local.autoDiscovered, true); assert.equal(local.repo, null);
    assert.equal(local.check.status, 'local'); assert.equal(local.runtime.state, 'unmanaged'); assert.equal(local.repoDisplay, '本地来源 · 未关联 GitHub');
    assert.equal(state.stats.total, 1); assert.equal(state.stats.installed, 1); assert.equal(state.stats.ready, 0); assert.equal(state.stats.unmanaged, 1); assert.equal(state.stats.updates, 0);
    let job = e.startCheck([]); job = await e.waitForIdle();
    assert.equal(job.status, 'success', JSON.stringify({ results: job.results, logs: job.logs }));
    assert.equal(job.results.find((entry) => entry.id === 'local-notes').status, 'local');
    state = await e.getState(); local = state.skills[0];
    assert.equal(local.check.status, 'local'); assert.equal(state.stats.updates, 0); assert.equal(state.stats.checked, 1);
    job = e.startUpdate([]); job = await e.waitForIdle();
    assert.equal(job.status, 'success', JSON.stringify({ results: job.results, logs: job.logs }));
    assert.equal(job.phase, '无需更新');
    assert.equal(job.progress.total, 0);
    assert.deepEqual(job.results, []);
    assert.equal(existsSync(path.join(home, 'skills', 'local-notes', 'node_modules')), false, 'unmanaged dependencies must not be installed');
    job = e.startUpdate(['local-notes']); job = await e.waitForIdle();
    assert.equal(job.status, 'success', JSON.stringify({ results: job.results, logs: job.logs }));
    assert.equal(job.results.find((entry) => entry.id === 'local-notes').status, 'local');
    assert.equal(existsSync(path.join(home, 'skills', 'local-notes', 'node_modules')), false, 'unmanaged dependencies must not be installed');
    // New skill is picked up without restarting; removing it retires it cleanly.
    await write(path.join(home, 'skills', 'another-static', 'SKILL.md'), '---\nname: Another\ndescription: Arrived later.\n---\n');
    state = await e.getState();
    assert.deepEqual(state.skills.map((entry) => entry.id), ['local-notes', 'another-static']);
    assert.equal(state.skills.find((entry) => entry.id === 'another-static').runtime.state, 'ready');
    await fsp.rm(path.join(home, 'skills', 'another-static'), { recursive: true, force: true });
    state = await e.getState();
    assert.deepEqual(state.skills.map((entry) => entry.id), ['local-notes']);
    assert.equal(state.stats.total, 1);
  });

  await test('partial-clone-uses-remembered-verified-tip-during-outage', async (home) => {
    const id = 'remembered-tip';
    const fixture = await makeRemote(home, id, { 'SKILL.md': '# v1\n' });
    const repo = path.join(home, 'skill-sources', id);
    await clone(fixture.remote, repo);
    const v1 = git(repo, 'rev-parse', 'HEAD');
    await fsp.cp(path.join(repo, 'SKILL.md'), path.join(home, 'skills', id, 'SKILL.md'));
    git(repo, 'config', 'remote.origin.promisor', 'true');
    const v2 = await publish(fixture, { 'SKILL.md': '# v2\n' });
    const reg = registry(fixtureRepos(home, [id]), [skill(id, id)]);
    let tipCalls = 0;
    const outage = { remoteTip: async () => { tipCalls += 1; throw Object.assign(new Error('simulated upstream rate limit'), { code: 'REMOTE_UNAVAILABLE' }); } };
    const e = engine(home, reg, outage);
    await e.init();
    e.state.lastCheck[id] = { status: 'error', latestRev: v2, branch: 'main', installedRev: v1 };
    let job = e.startCheck([id]);
    job = await e.waitForIdle();
    assert.equal(job.status, 'success', JSON.stringify({ results: job.results, logs: job.logs, error: job.error }));
    assert.equal(tipCalls, 1);
    assert.equal(job.results[0].status, 'available');
    assert.equal(job.results[0].latestRev, v2);
    assert.ok(job.logs.some((entry) => /上次已核实/.test(entry.text)));

    // Remembered data is scoped to the same repository and branch. A different
    // repository must still report the genuine upstream failure.
    const otherRepo = path.join(home, 'skill-sources', 'other-repo');
    await clone(fixture.remote, otherRepo);
    await write(path.join(home, 'skills', 'other', 'SKILL.md'), '# other\n');
    git(otherRepo, 'config', 'remote.origin.promisor', 'true');
    const otherReg = registry(fixtureRepos(home, ['other-repo']), [skill('other', 'other-repo')]);
    const other = engine(home, otherReg, outage);
    await other.init();
    job = other.startCheck(['other']); job = await other.waitForIdle();
    assert.equal(job.status, 'error');
    assert.equal(job.results[0].status, 'error');
    assert.match(job.results[0].error, /remoteTip|simulated upstream rate limit/);
  });
} finally {
  await fsp.rm(tmp, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
}
console.log(`\nAll ${passed} isolated integration suites passed; temporary fixtures removed.`);
