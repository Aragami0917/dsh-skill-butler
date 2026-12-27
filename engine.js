import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import * as fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadRegistry } from './registry.js';
// Versioned specifier ensures a live DSH plugin reload actually picks up the
// hardened transfer module instead of Node's already-cached v1.3.1 instance.
import { TransferError, fetchManifest, applyDelta } from './transfer.js?v=1.3.2';
import { autoSkillPresentation, isDiscoverableName, normalizeGitHubRemote, parseSkillMetadata } from './discovery.js';

const COMMAND_TIMEOUT = 12 * 60 * 1000;
const FETCH_TIMEOUT = 2 * 60 * 1000;
const CHECK_CONCURRENCY = 6;
const UPDATE_REUSE_MS = 5 * 60 * 1000;
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class ButlerError extends Error {
  constructor(message, code = 'INTERNAL', status = 500) {
    super(message);
    this.name = 'ButlerError';
    this.code = code;
    this.status = status;
  }
}

export function shortRev(rev) {
  return typeof rev === 'string' && rev.length > 7 ? rev.slice(0, 7) : (rev || '—');
}

function cleanOutput(text, max = 1800) {
  const clean = String(text ?? '').replace(ANSI, '').replace(/\r/g, '').trim();
  return clean.length > max ? `…${clean.slice(-max)}` : clean;
}

function sha(value) {
  return createHash('sha256').update(value).digest('hex').slice(0, 20);
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function publicJob(job) {
  if (!job) return null;
  const { children, ...rest } = job;
  return clone(rest);
}

/**
 * File-and-process orchestrator. It deliberately uses only Node built-ins: the
 * Host process already provides them, and updates must keep working with no
 * browser open and with no third-party packages loaded from the workspace.
 */
export class ButlerEngine {
  constructor(options = {}) {
    this.options = options;
    this.homeDir = path.resolve(options.homeDir || process.env.DSH_HOME || path.join(os.homedir(), '.dsh'));
    // New installations start with automatic discovery only. Machine-local
    // curated recipes live outside the package, so no author-specific skills
    // are pre-registered for other users.
    this.registry = options.registry || loadRegistry(this.homeDir);
    this.custom = options.custom || null; // Used by the isolated integration test fixture only.
    this.skillRoot = path.join(this.homeDir, 'skills');
    this.sourceRoot = path.join(this.homeDir, 'skill-sources');
    this.dataDir = path.join(this.homeDir, 'skill-butler');
    this.stagingDir = path.join(this.dataDir, 'staging');
    this.statePath = path.join(this.dataDir, 'state.json');
    this.gitCommand = options.gitCommand || this.#findGit();
    this.nodeCommand = options.nodeCommand || path.join(this.homeDir, 'tools', 'node', 'node.exe');
    if (!existsSync(this.nodeCommand)) this.nodeCommand = 'node';
    this.npmCli = options.npmCli || path.join(this.homeDir, 'tools', 'node', 'node_modules', 'npm', 'bin', 'npm-cli.js');
    this.pythonCommand = options.pythonCommand || this.#findPython();
    this.env = { ...process.env, ...(options.env || {}) };
    this.state = null;
    this.initPromise = null;
    this.activeJob = null;
    this.activePromise = null;
    this.lastJob = null;
    this.testHooks = options.testHooks || {};
    this.checkConcurrency = Math.max(1, Math.min(16, Number(options.checkConcurrency) || CHECK_CONCURRENCY));
    this.updateReuseMs = Math.max(0, Number(options.updateReuseMs ?? UPDATE_REUSE_MS) || 0);
    this.discoveryScannedAt = 0;
    this.discoveryPromise = null;
  }

  #findGit() {
    const bundled = path.join(this.homeDir, 'tools', 'git', 'cmd', 'git.exe');
    return existsSync(bundled) ? bundled : 'git';
  }

  #findPython() {
    const local = path.join(path.dirname(this.homeDir), 'AppData', 'Local', 'Programs', 'Python', 'Python312', 'python.exe');
    return existsSync(local) ? local : 'python';
  }

  /** Refresh a read-only catalogue of direct child skills not in the static registry. */
  async #discoverSkills({ force = false, job = null } = {}) {
    if (!this.state) await this.#load();
    if (!force && Date.now() - this.discoveryScannedAt < 2000) return false;
    if (this.discoveryPromise) return this.discoveryPromise;
    this.discoveryScannedAt = Date.now();
    this.discoveryPromise = (async () => {
      let changed = false;
      let entries = [];
      try { entries = await fsp.readdir(this.skillRoot, { withFileTypes: true }); } catch (error) { if (error.code !== 'ENOENT') return false; }
      const dirs = new Map();
      for (const entry of entries) {
        // Only real directories directly below the managed root. Never follow
        // symlinks/junctions here: an update must not write outside skillRoot.
        if (entry.isDirectory() && isDiscoverableName(entry.name)) dirs.set(entry.name, path.join(this.skillRoot, entry.name));
      }
      const staticIds = new Set(this.registry.skills.map((skill) => skill.id));
      for (const id of Object.keys(this.state.discovered)) {
        if (!dirs.has(id) || staticIds.has(id)) {
          delete this.state.discovered[id]; delete this.state.items[id]; delete this.state.lastCheck[id]; changed = true;
        }
      }
      for (const [id, dir] of dirs) {
        if (staticIds.has(id)) continue;
        this.#checkCancelled(job);
        const skillFile = path.join(dir, 'SKILL.md');
        let stat;
        try { stat = await fsp.stat(skillFile); } catch { continue; }
        if (!stat.isFile()) continue;
        const existing = this.state.discovered[id];
        const hasGit = existsSync(path.join(dir, '.git'));
        let configMtime = '';
        try { configMtime = String((await fsp.stat(path.join(dir, '.git', 'config'))).mtimeMs); } catch {}
        const gitSignature = `${hasGit ? 'git' : 'dir'}:${configMtime}`;
        if (existing && existing.gitSignature === gitSignature && existing.skillMtimeMs === stat.mtimeMs) continue;
        let raw;
        try {
          const handle = await fsp.open(skillFile, 'r');
          try {
            const buffer = Buffer.alloc(128 * 1024);
            const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
            raw = buffer.subarray(0, bytesRead).toString('utf8');
          } finally { await handle.close(); }
        } catch { continue; }
        let display = null;
        if (hasGit) {
          try {
            const remote = await this.#git(['config', '--get', 'remote.origin.url'], { cwd: dir, job, timeoutMs: 5000, allowFail: true });
            if (remote.code === 0) display = normalizeGitHubRemote(remote.stdout.split(/\r?\n/)[0]);
          } catch {}
        }
        this.#checkCancelled(job);
        const metadata = parseSkillMetadata(raw, id);
        const presentation = autoSkillPresentation(id);
        const manifestMarkers = ['package.json', 'requirements.txt', 'pyproject.toml', 'environment.yml'];
        const next = {
          id, title: metadata.name, description: metadata.description, tagline: metadata.tagline,
          glyph: presentation.glyph, accent: presentation.accent,
          source: display ? 'git' : 'local', display: display || null, repo: display ? `auto:${id}` : null,
          hasExternalDeps: manifestMarkers.some((marker) => existsSync(path.join(dir, marker))),
          skillMtimeMs: stat.mtimeMs, gitSignature, discoveredAt: existing?.discoveredAt || new Date().toISOString(),
        };
        const comparable = (entry) => entry ? { ...entry, discoveredAt: null } : null;
        if (JSON.stringify(comparable(existing)) === JSON.stringify(comparable(next))) continue;
        if (existing && (existing.source !== next.source || existing.display !== next.display)) delete this.state.lastCheck[id];
        this.state.discovered[id] = next;
        changed = true;
      }
      return changed;
    })().finally(() => { this.discoveryPromise = null; });
    return this.discoveryPromise;
  }

  get skillIds() {
    const discovered = Object.keys(this.state?.discovered || {}).filter((id) => !this.registry.skills.some((skill) => skill.id === id));
    return [...this.registry.skills.map((skill) => skill.id), ...discovered];
  }

  #repo(repoName) {
    if (this.custom?.repos?.[repoName]) return this.custom.repos[repoName];
    const repo = this.registry.repos[repoName];
    if (repo) return { ...repo, gitDir: path.join(repo.location === 'skill' ? this.skillRoot : this.sourceRoot, repo.dir) };
    const id = typeof repoName === 'string' && repoName.startsWith('auto:') ? repoName.slice(5) : null;
    const meta = id ? this.state?.discovered?.[id] : null;
    if (meta?.source === 'git' && meta.display) {
      return { dir: id, location: 'skill', display: meta.display, label: meta.title || id, gitDir: path.join(this.skillRoot, id), auto: true };
    }
    throw new ButlerError(`未知的上游仓库：${repoName}`, 'BAD_REGISTRY');
  }

  #skill(id) {
    const skill = this.registry.skills.find((item) => item.id === id);
    if (skill) return skill;
    const meta = this.state?.discovered?.[id];
    if (!meta) throw new ButlerError(`未知的技能：${id}`, 'INVALID_IDS', 400);
    const git = meta.source === 'git' && meta.display;
    const runtime = meta.hasExternalDeps
      ? { type: 'discovered', label: '自动发现 · 外部依赖未代管', short: '外部依赖' }
      : { type: 'none', label: git ? '自动发现 · Git 跟踪' : '仅本地', short: git ? 'Git 来源' : '仅本地' };
    const notice = git
      ? (meta.hasExternalDeps ? '自动发现 Git 来源，可跟踪代码更新；检测到依赖清单，但外部依赖不会自动安装或升级。' : '自动发现 Git 来源；更新时保留原有运行环境和本地未跟踪文件。')
      : '只读取了本地技能，未找到 GitHub 上游；当前仅展示与运行环境检查，不会自动更新。';
    return {
      id: meta.id, title: meta.title, repo: git ? `auto:${id}` : null, subdir: '', location: 'skill',
      runtime, tags: ['自动发现', git ? 'Git 托管' : '仅本地'], glyph: meta.glyph, accent: meta.accent,
      description: meta.description, tagline: meta.tagline, notice, autoDiscovered: true,
      repoDisplay: git ? meta.display : '本地来源 · 未关联 GitHub',
    };
  }

  #repoDisplay(repoName, skill = null) {
    if (!repoName) return skill?.repoDisplay || '本地来源';
    return this.custom?.repos?.[repoName]?.display || this.registry.repos[repoName]?.display || skill?.repoDisplay || repoName;
  }

  #installedDir(skill) { return path.join(this.skillRoot, skill.id); }
  #isInstalled(skill) { return existsSync(path.join(this.#installedDir(skill), 'SKILL.md')); }
  #baseEnv(job, extra = {}) {
    return {
      ...this.env,
      GIT_TERMINAL_PROMPT: '0',
      GIT_OPTIONAL_LOCKS: '0',
      GCM_INTERACTIVE: 'never',
      NO_COLOR: '1',
      npm_config_update_notifier: 'false',
      PYTHONIOENCODING: 'utf-8',
      ...extra,
    };
  }

  async #exec(command, args, { cwd, env, timeoutMs = COMMAND_TIMEOUT, job } = {}) {
    if (job?.cancelRequested) throw new ButlerError('操作已取消', 'CANCELLED', 409);
    const tracked = { child: null };
    if (this.testHooks.beforeExec) await this.testHooks.beforeExec({ command, args, cwd, job, tracked });
    return new Promise((resolve) => {
      let stdout = '';
      let stderr = '';
      let settled = false;
      let timer;
      let child;
      try {
        child = spawn(command, args, {
          cwd, env: env || this.#baseEnv(job), windowsHide: true, shell: false,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (error) {
        resolve({ code: -1, stdout: '', stderr: error.message, error });
        return;
      }
      tracked.child = child;
      job?.children?.add(child);
      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        job?.children?.delete(child);
        resolve(result);
      };
      child.stdout?.on('data', (chunk) => { stdout += chunk.toString('utf8'); if (stdout.length > 240000) stdout = stdout.slice(-200000); });
      child.stderr?.on('data', (chunk) => { stderr += chunk.toString('utf8'); if (stderr.length > 240000) stderr = stderr.slice(-200000); });
      child.once('error', (error) => finish({ code: -1, stdout, stderr: `${stderr}\n${error.message}`.trim(), error }));
      child.once('close', (code, signal) => finish({ code: code ?? -1, signal, stdout, stderr }));
      timer = setTimeout(() => {
        if (settled) return;
        this.#killTree(child);
        finish({ code: -2, stdout, stderr: `${stderr}\n命令执行超时`.trim() });
      }, timeoutMs);
      timer.unref?.();
    });
  }

  #killTree(child) {
    if (!child?.pid) return;
    try {
      if (process.platform === 'win32') {
        const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        killer.on('error', () => { try { child.kill(); } catch {} });
        killer.unref?.();
      } else {
        try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill('SIGTERM'); }
      }
    } catch { try { child.kill(); } catch {} }
  }

  async #git(args, { cwd, job, timeoutMs = COMMAND_TIMEOUT, allowFail = false } = {}) {
    const result = await this.#exec(this.gitCommand, ['-c', 'core.quotepath=false', ...args], { cwd, job, timeoutMs });
    if (job?.cancelRequested) throw new ButlerError('操作已取消', 'CANCELLED', 409);
    if (result.code !== 0 && !allowFail) {
      const detail = cleanOutput(result.stderr || result.stdout || `退出码 ${result.code}`, 650);
      throw new ButlerError(detail || 'Git 命令执行失败', 'GIT_FAILED', 502);
    }
    return { ...result, stdout: result.stdout.trim(), stderr: result.stderr.trim() };
  }

  /**
   * Prefer Git's normal ref advertisement (no API quota). The small GitHub
   * API call is only a fallback when the Git transport is interrupted.
   */
  async #remoteTip(repo, branch, job) {
    const direct = await this.#exec(this.gitCommand, [
      '-c', 'core.quotepath=false', 'ls-remote', '--heads', 'origin', `refs/heads/${branch}`,
    ], { cwd: repo.gitDir, job, timeoutMs: 12000, env: this.#baseEnv(job) });
    this.#checkCancelled(job);
    const directRev = direct.code === 0 ? (direct.stdout.trim().split(/\s+/)[0] || '').toLowerCase() : '';
    if (/^[0-9a-f]{40,64}$/.test(directRev)) return directRev;
    this.#log(job, 'warn', `${repo.label || repo.display}：Git 引用查询较慢，改用 GitHub 版本 API…`);
    const systemCurl = path.join(this.env.SystemRoot || 'C:\\Windows', 'System32', 'curl.exe');
    const curl = existsSync(systemCurl) ? systemCurl : 'curl';
    const encoded = branch.split('/').map(encodeURIComponent).join('/');
    const result = await this.#exec(curl, [
      '--location', '--fail', '--silent', '--show-error', '--compressed', '--connect-timeout', '10', '--max-time', '28',
      '--user-agent', 'dsh-skill-butler', '--header', 'Accept: application/vnd.github+json',
      `https://api.github.com/repos/${repo.display}/commits/${encoded}`,
    ], { job, timeoutMs: 32000 });
    this.#checkCancelled(job);
    if (result.code !== 0) throw new ButlerError(`Git 引用查询与版本 API 均不可用：${cleanOutput(result.stderr || `curl ${result.code}`, 220)}`, 'REMOTE_UNAVAILABLE');
    let parsed;
    try { parsed = JSON.parse(result.stdout); } catch { throw new ButlerError('GitHub API 返回了无法解析的响应', 'REMOTE_UNAVAILABLE'); }
    const rev = String(parsed?.sha || '').toLowerCase();
    if (!/^[0-9a-f]{40,64}$/.test(rev)) throw new ButlerError(`GitHub API：${cleanOutput(parsed?.message || '响应缺少提交号', 220)}`, 'REMOTE_UNAVAILABLE');
    return rev;
  }

  #checkCancelled(job) {
    if (job?.cancelRequested) throw new ButlerError('操作已取消', 'CANCELLED', 409);
  }

  #log(job, level, text, id = null) {
    const entry = { at: new Date().toISOString(), level, text, id };
    if (job) {
      job.logs.push(entry);
      if (job.logs.length > 140) job.logs.splice(0, job.logs.length - 140);
    }
    if (this.state) {
      this.state.activity.push(entry);
      if (this.state.activity.length > 100) this.state.activity.splice(0, this.state.activity.length - 100);
    }
  }

  async #save() {
    await fsp.mkdir(this.dataDir, { recursive: true });
    const temp = `${this.statePath}.${process.pid}.tmp`;
    await fsp.writeFile(temp, JSON.stringify(this.state, null, 2), 'utf8');
    await fsp.rename(temp, this.statePath);
  }

  async #load() {
    await fsp.mkdir(this.stagingDir, { recursive: true });
    if (this.state) return;
    try {
      const parsed = JSON.parse(await fsp.readFile(this.statePath, 'utf8'));
      this.state = {
        version: 2, initializedAt: parsed.initializedAt || null,
        items: parsed.items || {}, lastCheck: parsed.lastCheck || {},
        discovered: parsed.discovered && typeof parsed.discovered === 'object' ? parsed.discovered : {},
        activity: Array.isArray(parsed.activity) ? parsed.activity : [],
      };
      this.lastJob = parsed.lastJob || null;
      // v2 no longer retains update snapshots. Persist the migration now so
      // obsolete backup paths are removed from state even if no job runs.
      if (parsed.version !== 2 || parsed.history !== undefined) await this.#save();
    } catch (error) {
      if (error.code !== 'ENOENT') {
        // Keep a corrupt state aside so recovery is possible; installations remain untouched.
        try { await fsp.rename(this.statePath, `${this.statePath}.corrupt-${Date.now()}`); } catch {}
      }
      this.state = { version: 2, initializedAt: null, items: {}, lastCheck: {}, discovered: {}, activity: [] };
    }
  }

  async init() {
    if (this.state?.initializedAt) return this;
    if (this.initPromise) return this.initPromise;
    this.initPromise = (async () => {
      await this.#load();
      if (this.state.initializedAt) return;
      for (const skill of this.registry.skills) {
        if (!this.state.items[skill.id] && this.#isInstalled(skill)) {
          let installedRev = null;
          try {
            if (this.custom?.repos?.[skill.repo] || this.registry.repos[skill.repo]?.location === 'skill') {
              installedRev = (await this.#git(['rev-parse', 'HEAD'], { cwd: this.#installedDir(skill) })).stdout;
            } else {
              installedRev = (await this.#git(['rev-parse', 'HEAD'], { cwd: this.#repo(skill.repo).gitDir })).stdout;
            }
          } catch {}
          this.state.items[skill.id] = {
            deployedRev: installedRev,
            depsFingerprint: await this.#depsFingerprint(skill, this.#installedDir(skill)),
            installedAt: new Date().toISOString(), lastSyncedAt: null,
          };
        }
      }
      await this.#discoverSkills({ force: true });
      this.state.initializedAt = new Date().toISOString();
      await this.#save();
    })().catch((error) => { this.initPromise = null; throw error; });
    return this.initPromise;
  }

  async #depsFingerprint(skill, dir) {
    try {
      const runtime = skill.runtime || { type: 'none' };
      if (runtime.type === 'pip') return 'pip:' + sha(await fsp.readFile(path.join(dir, runtime.manifest)));
      if (runtime.type === 'npm-ci') return 'npm:' + sha(await fsp.readFile(path.join(dir, runtime.lock)));
      if (runtime.type === 'npm-packages') return 'packages:' + sha(JSON.stringify(runtime.packages.map((item) => item.spec)));
      if (runtime.type === 'python-shared') return 'python:' + sha(JSON.stringify(runtime.modules));
      if (runtime.type === 'discovered') return 'discovered:not-managed';
      return 'static';
    } catch { return 'manifest-missing'; }
  }

  async getState() {
    await this.init();
    await this.#reloadExternalState();
    // The panel polls state. A fresh directory listing makes a newly deployed
    // skill appear immediately, without waiting for a throttle window.
    if (await this.#discoverSkills({ force: true })) await this.#save();
    const skills = [];
    for (const id of this.skillIds) {
      const skill = this.#skill(id);
      const installed = this.#isInstalled(skill);
      const runtime = await this.#runtimeStatus(skill);
      const check = this.state.lastCheck[skill.id] || { status: 'unchecked' };
      skills.push({
        ...clone(skill), installed, runtime,
        repoDisplay: this.#repoDisplay(skill.repo, skill),
        check: clone(!skill.repo && installed ? { ...check, status: 'local' } : check),
        deployedRev: this.state.items[skill.id]?.deployedRev || null,
        lastSyncedAt: this.state.items[skill.id]?.lastSyncedAt || null,
      });
    }
    const installedSkills = skills.filter((s) => s.installed);
    const checkedTimes = Object.values(this.state.lastCheck).map((c) => c.checkedAt).filter(Boolean).sort();
    const job = this.activeJob || this.lastJob;
    return {
      schema: 1, generatedAt: new Date().toISOString(),
      product: { name: '技能管家', english: 'Skill Butler', version: '1.3.2', tagline: '让每一个技能，都保持在最佳状态。' },
      skills,
      stats: {
        total: skills.length, installed: installedSkills.length,
        updates: installedSkills.filter((s) => s.check.status === 'available').length,
        ready: installedSkills.filter((s) => s.runtime.state === 'ready').length,
        unmanaged: installedSkills.filter((s) => s.runtime.state === 'unmanaged').length,
        autoDiscovered: skills.filter((s) => s.autoDiscovered).length,
        sources: new Set(installedSkills.filter((s) => s.repo).map((s) => s.repo)).size,
        checked: installedSkills.filter((s) => s.check.checkedAt).length,
      },
      lastCheckAt: checkedTimes.length ? checkedTimes[checkedTimes.length - 1] : null,
      job: publicJob(job),
      activity: clone(this.state.activity.slice(-48)),
    };
  }

  async #reloadExternalState() {
    // The Host is the only writer, but a fresh process may have been started
    // while another instance updated files. Reloading the tiny JSON is cheap.
    if (!this.activeJob) {
      try {
        const parsed = JSON.parse(await fsp.readFile(this.statePath, 'utf8'));
        this.state.items = parsed.items || {};
        this.state.lastCheck = parsed.lastCheck || {};
        this.state.discovered = parsed.discovered && typeof parsed.discovered === 'object' ? parsed.discovered : {};
        this.state.activity = Array.isArray(parsed.activity) ? parsed.activity : this.state.activity || [];
        this.lastJob = parsed.lastJob || this.lastJob;
      } catch {}
    }
  }

  #hasModules(dir, required) {
    if (!required?.length) return existsSync(path.join(dir, 'node_modules'));
    return required.every((name) => existsSync(path.join(dir, 'node_modules', ...name.split('/'))));
  }

  async #runtimeStatus(skill) {
    const runtime = skill.runtime || { type: 'none' };
    const base = { type: runtime.type, label: runtime.label, short: runtime.short || null };
    if (runtime.type === 'none') return { ...base, state: 'ready' };
    if (!this.#isInstalled(skill)) return { ...base, state: 'missing' };
    if (runtime.type === 'discovered') return { ...base, state: 'unmanaged' };
    const dir = this.#installedDir(skill);
    const stored = this.state.items[skill.id]?.depsFingerprint;
    const expected = await this.#depsFingerprint(skill, dir);
    if (!stored || stored !== expected) return { ...base, state: 'stale' };
    if (runtime.type === 'npm-ci' && !this.#hasModules(path.join(dir, runtime.cwd || ''), runtime.required)) {
      return { ...base, state: 'missing' };
    }
    if (runtime.type === 'npm-packages') {
      if (!this.#hasModules(dir, runtime.packages.map((item) => item.name))) return { ...base, state: 'missing' };
      const bun = path.join(this.homeDir, 'tools', 'npm-global', 'bun.cmd');
      if (!existsSync(bun) && !existsSync(path.join(dir, 'node_modules', '.bin', 'bun'))) return { ...base, state: 'interpreter-missing' };
    }
    return { ...base, state: 'ready' };
  }

  #normalizeIds(ids, { availableOnly = false } = {}) {
    if (ids == null) ids = [];
    if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) throw new ButlerError('ids 必须是技能名称数组', 'INVALID_IDS', 400);
    if (ids.length === 0) {
      if (availableOnly) return this.skillIds.filter((id) => this.state.lastCheck[id]?.status === 'available');
      return [...this.skillIds];
    }
    const unique = [...new Set(ids)];
    for (const id of unique) this.#skill(id);
    return unique;
  }

  #assertIdle() {
    if (this.activeJob) throw new ButlerError('已有任务正在执行，请等待完成或先取消', 'BUSY', 409);
  }

  startCheck(ids = []) {
    this.#assertIdle();
    return this.#start('check', ids);
  }

  startUpdate(ids = []) {
    this.#assertIdle();
    return this.#start('update', ids);
  }

  #start(type, ids) {
    const planned = type === 'update' && Array.isArray(ids) && ids.length === 0
      ? this.skillIds.filter((id) => this.state.lastCheck[id]?.status === 'available').length
      : (Array.isArray(ids) ? ids.length || this.skillIds.length : this.skillIds.length);
    const job = {
      id: randomUUID(), type, status: 'queued', phase: '准备中', startedAt: new Date().toISOString(), finishedAt: null,
      currentId: null, progress: { done: 0, total: planned },
      message: type === 'check' ? '准备检查更新…' : '准备同步技能…',
      logs: [], results: [], error: null, cancelRequested: false, children: new Set(),
    };
    this.activeJob = job;
    this.lastJob = null;
    this.activePromise = (async () => {
      await sleep(15);
      job.status = 'running';
      try {
        await this.init();
        this.#checkCancelled(job);
        if (type === 'check') await this.#runCheckJob(job, ids);
        else await this.#runUpdateJob(job, ids);
        if (job.cancelRequested) {
          job.status = 'cancelled'; job.message = '任务已取消，原有技能未受影响。';
        } else {
          const failures = job.results.filter((item) => !item.ok).length;
          job.status = failures === 0 ? 'success' : (failures === job.results.length ? 'error' : 'partial');
        }
      } catch (error) {
        job.status = error?.code === 'CANCELLED' || job.cancelRequested ? 'cancelled' : 'error';
        job.error = cleanOutput(error?.message || String(error), 1000) || '未知错误';
        if (job.status === 'error') this.#log(job, 'error', job.error);
      } finally {
        job.finishedAt = new Date().toISOString();
        job.currentId = null;
        if (job.status === 'cancelled') { job.phase = '已取消'; job.message = '任务已取消，原有技能未受影响。'; }
        else if (job.status === 'error') { job.phase = '未完成'; job.message = job.error || '任务未完成，请查看运行记录。'; }
        else if (job.status === 'partial') { job.phase = '部分完成'; job.message = `已完成，但有 ${job.results.filter((item) => !item.ok).length} 项需要留意。`; }
        else {
          if (!job.phase || job.phase === 'running' || job.phase === 'queued') job.phase = '已完成';
          if (!job.message || ['success', 'done', '已完成'].includes(job.message)) job.message = '全部完成。';
        }
        this.activeJob = null;
        this.lastJob = clone(publicJob(job));
        this.state.lastJob = this.lastJob;
        try { await this.#save(); } catch {}
      }
    })();
    return publicJob(job);
  }

  async waitForIdle() {
    if (this.activePromise) await this.activePromise;
    return this.lastJob;
  }

  cancel() {
    const job = this.activeJob;
    if (!job) return false;
    job.cancelRequested = true;
    job.phase = '正在取消…';
    this.#log(job, 'warn', '收到取消请求，正在停止当前操作…');
    for (const child of [...(job.children || [])]) this.#killTree(child);
    return true;
  }

  async #inspectRepo(repoName, job, cache) {
    if (cache.has(repoName)) return cache.get(repoName);
    const promise = (async () => {
      const repo = this.#repo(repoName);
      if (this.testHooks?.inspectRepo) return this.testHooks.inspectRepo(repo, job);
      if (!existsSync(repo.gitDir)) throw new ButlerError(`找不到上游仓库目录：${repo.dir}`, 'REPO_MISSING');
      const currentRev = (await this.#git(['rev-parse', 'HEAD'], { cwd: repo.gitDir, job })).stdout;
      let branch = (await this.#git(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: repo.gitDir, job, allowFail: true })).stdout;
      if (!branch || branch === 'HEAD') {
        const remoteHead = (await this.#git(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], { cwd: repo.gitDir, job, allowFail: true })).stdout;
        branch = remoteHead ? remoteHead.replace(/^origin\//, '') : 'main';
      }
      const remoteBranch = `origin/${branch}`;
      // Browser-installed Git checkouts are commonly shallow AND promisor
      // clones.  Fast-forwarding those invokes a nested lazy blob fetch which
      // can stall on Windows.  Version changes use the immutable GitHub
      // archive instead; ordinary full clones keep the faster Git path.
      const partialClone = (await this.#git(['config', '--bool', 'remote.origin.promisor'], { cwd: repo.gitDir, job, allowFail: true })).stdout === 'true';
      let targetRev;
      let range = [0, 0];
      let dirtyOutput = '';
      const tip = this.testHooks?.remoteTip
        ? () => this.testHooks.remoteTip(repo, branch, job)
        : () => this.#remoteTip(repo, branch, job);
      if (partialClone) {
        if (!/^[A-Za-z0-9._/-]+$/.test(branch)) throw new ButlerError('无法识别上游默认分支。', 'REMOTE_BRANCH_INVALID');
        try {
          targetRev = await tip();
        } catch (error) {
          if (error?.code === 'CANCELLED' || job?.cancelRequested) throw error;
          // GitHub can rate-limit anonymous API requests and sometimes drops
          // direct Git connections too. A previously advertised, immutable
          // commit is still a safe update target: its tree is fetched by SHA
          // and every blob is verified. Never invent a revision or substitute
          // a different repository's history; otherwise keep the real error.
          const remembered = error?.code === 'REMOTE_UNAVAILABLE'
            ? Object.entries(this.state.lastCheck || {}).find(([id, info]) =>
              this.skillIds.includes(id) && this.#skill(id)?.repo === repoName && info?.branch === branch && /^[0-9a-f]{40,64}$/.test(String(info.latestRev || '')))?.[1]
            : null;
          if (!remembered) throw error;
          targetRev = remembered.latestRev;
          this.#log(job, 'warn', `${repo.label || repo.display}：暂时无法查询远端引用，改用上次已核实的版本 ${shortRev(targetRev)}；更新内容仍逐文件校验。`);
        }
        if (!/^[0-9a-f]{40,64}$/.test(targetRev)) throw new ButlerError(`找不到 ${repo.display} 的远端分支 ${remoteBranch}`, 'REMOTE_BRANCH_MISSING');
        // Deployed partial clones are updated from an archive and tracked by
        // the deployed commit recorded in state.json. Their original checkout
        // may remain at the first-installed revision, so HEAD is not a useful
        // ahead/behind baseline here. A different remote tip means available.
        if (currentRev !== targetRev) range = [0, 1];
      } else {
        // A full clone already at the advertised tip needs no object transfer.
        // Only fetch when the lightweight ref lookup actually finds something
        // new; if that lookup is unavailable, let Git fetch try instead.
        let advertised = '';
        try { advertised = await tip(); } catch (error) {
          if (error?.code === 'CANCELLED' || job?.cancelRequested) throw error;
        }
        if (advertised === currentRev) targetRev = advertised;
        else await this.#git(['fetch', '--prune', 'origin'], { cwd: repo.gitDir, job, timeoutMs: FETCH_TIMEOUT });
        const targetRef = `refs/remotes/${remoteBranch}`;
        if (!targetRev) {
          const exists = await this.#git(['rev-parse', '--verify', '--quiet', `${targetRef}^{commit}`], { cwd: repo.gitDir, job, allowFail: true });
          if (exists.code !== 0) throw new ButlerError(`找不到 ${repo.display} 的远端分支 ${remoteBranch}`, 'REMOTE_BRANCH_MISSING');
          targetRev = exists.stdout;
          range = (await this.#git(['rev-list', '--left-right', '--count', `HEAD...${targetRev}`], { cwd: repo.gitDir, job })).stdout.split(/\s+/).map(Number);
        }
        dirtyOutput = (await this.#git(['status', '--porcelain', '--untracked-files=no'], { cwd: repo.gitDir, job })).stdout;
      }
      return {
        ok: true, repoName, gitDir: repo.gitDir, location: repo.location, display: repo.display, label: repo.label || repo.display,
        currentRev, targetRev, branch, remoteBranch, ahead: range[0] || 0, behind: range[1] || 0, dirty: Boolean(dirtyOutput), partialClone,
      };
    })().catch((error) => ({
        ok: false, repoName, display: this.#repoDisplay(repoName),
      error: cleanOutput(error?.message || String(error), 700), cancelled: error?.code === 'CANCELLED',
    }));
    cache.set(repoName, promise);
    return promise;
  }

  async #checkSkills(job, ids, { total = ids.length } = {}) {
    const repoCache = new Map();
    const checked = new Map();
    const connectingRepos = new Set();
    const answeredRepos = new Set();
    const results = new Array(ids.length);
    const failures = [];
    let next = 0;
    let done = 0;
    let fatal = null;
    job.phase = '查询上游';
    job.progress.total = total;
    this.#log(job, 'info', `开始检查 ${ids.length} 个技能的上游仓库…`);
    const checkOne = async (index) => {
      this.#checkCancelled(job);
      const skill = this.#skill(ids[index]);
      job.currentId = skill.id;
      if (!this.#isInstalled(skill)) {
        const info = { status: 'missing', checkedAt: new Date().toISOString(), error: '本地未安装该技能' };
        this.state.lastCheck[skill.id] = info;
        checked.set(skill.id, { ok: false, info, repo: null, skill });
        failures.push(skill.title);
        results[index] = { ok: false, id: skill.id, status: 'missing', error: info.error };
        return;
      }
      if (!skill.repo) {
        const info = { status: 'local', checkedAt: new Date().toISOString(), installedRev: this.state.items[skill.id]?.deployedRev || null, latestRev: null, behind: 0, ahead: 0, dirty: false, error: null };
        this.state.lastCheck[skill.id] = info;
        checked.set(skill.id, { ok: true, info, repo: null, skill, local: true });
        results[index] = { ok: true, id: skill.id, status: 'local' };
        return;
      }
      let repo;
      try {
        if (!connectingRepos.has(skill.repo)) {
          connectingRepos.add(skill.repo);
          this.#log(job, 'info', `连接 ${this.#repoDisplay(skill.repo, skill)}…`);
        }
        repo = await this.#inspectRepo(skill.repo, job, repoCache);
        if (!answeredRepos.has(skill.repo) && repo.ok) {
          answeredRepos.add(skill.repo);
          this.#log(job, 'success', `${repo.label || repo.display} 已响应，远端 ${shortRev(repo.targetRev)}`);
        }
      } catch (error) {
        repo = { ok: false, repoName: skill.repo, error: cleanOutput(error?.message || String(error), 700) };
      }
      if (!repo.ok) {
        if (repo.cancelled) throw new ButlerError('操作已取消', 'CANCELLED', 409);
        const info = { ...(this.state.lastCheck[skill.id] || {}), status: 'error', checkedAt: new Date().toISOString(), error: repo.error };
        this.state.lastCheck[skill.id] = info;
        checked.set(skill.id, { ok: false, info, repo, skill });
        failures.push(skill.title);
        results[index] = { ok: false, id: skill.id, status: 'error', error: repo.error };
        return;
      }
      const item = this.state.items[skill.id];
      const installedRev = item?.deployedRev || repo.currentRev;
      let behind = 0;
      let ahead = 0;
      if (installedRev !== repo.targetRev) {
        if (repo.partialClone) {
          // Porcelain-only promisor checkouts do not contain the new remote
          // objects. Asking git to count them can trigger an implicit lazy
          // fetch and hang for tens of seconds; the advertised tip is newer.
          behind = Math.max(1, repo.behind || 0);
          ahead = repo.ahead || 0;
        } else {
          const count = await this.#git(['rev-list', '--left-right', '--count', `${installedRev}...${repo.targetRev}`], { cwd: repo.gitDir, job, allowFail: true });
          if (count.code === 0) {
            const parts = count.stdout.trim().split(/\s+/).map(Number);
            ahead = parts[0] || 0; behind = parts[1] || 0;
          } else behind = repo.behind;
        }
      }
      const blockedByDirty = repo.dirty && behind > 0;
      const status = behind > 0 ? (repo.ahead > 0 || blockedByDirty ? 'blocked' : 'available') : (repo.dirty ? 'dirty' : 'current');
      const error = status === 'blocked'
        ? (repo.dirty ? '本地有未提交的修改，已暂停自动更新' : '本地仓库与上游已分叉，无法快进')
        : status === 'dirty' ? '本地有未提交的修改' : null;
      const info = {
        checkedAt: new Date().toISOString(), status, installedRev, currentRev: repo.currentRev, latestRev: repo.targetRev,
        partialClone: Boolean(repo.partialClone), branch: repo.branch, remoteBranch: repo.remoteBranch, behind, ahead, dirty: repo.dirty, error,
      };
      this.state.lastCheck[skill.id] = info;
      checked.set(skill.id, { ok: true, info, repo, skill });
      results[index] = { ok: true, id: skill.id, status, behind, latestRev: repo.targetRev };
      if (status === 'available') this.#log(job, 'update', `${skill.title} 有 ${behind} 个新提交可更新`, skill.id);
    };
    const worker = async () => {
      while (!fatal) {
        try {
          this.#checkCancelled(job);
          const index = next; next += 1;
          if (index >= ids.length) return;
          await checkOne(index);
          done += 1;
          job.progress.done = done;
        } catch (error) {
          if (!fatal) fatal = error;
          return;
        }
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(this.checkConcurrency, ids.length) }, () => worker()));
      if (fatal) throw fatal;
    } finally {
      job.currentId = null;
      job.results = results.filter(Boolean);
    }
    return { checked, failures };
  }

  async #runCheckJob(job, ids) {
    await this.#discoverSkills({ force: true, job });
    ids = this.#normalizeIds(ids);
    const { checked, failures } = await this.#checkSkills(job, ids);
    const updates = [...checked.values()].filter((entry) => entry.ok && entry.info.status === 'available').length;
    const errors = [...checked.values()].filter((entry) => !entry.ok).length;
    const localOnly = [...checked.values()].filter((entry) => entry.local).length;
    const unmanaged = [...checked.values()].filter((entry) => entry.ok && entry.info.status === 'current' && entry.skill.runtime?.type === 'discovered').length;
    job.progress.done = ids.length;
    job.phase = errors ? '部分完成' : '检查完成';
    if (localOnly) this.#log(job, 'info', `已自动发现 ${localOnly} 个仅本地技能；未关联 GitHub 来源，不参与自动更新。`);
    if (unmanaged) this.#log(job, 'info', `${unmanaged} 个自动发现的技能带有依赖清单；仅跟踪代码，外部依赖请自行管理。`);
    if (errors) this.#log(job, 'warn', `检查完成：${updates} 个可更新，${errors} 个未能检查。`);
    else if (updates) this.#log(job, 'success', `检查完成：发现 ${updates} 个可更新，其余 ${ids.length - updates} 个已是最新。`);
    else if (localOnly || unmanaged) this.#log(job, 'success', '检查完成：已跟踪的上游技能都是最新版本。');
    else this.#log(job, 'success', '检查完成：所有已接管技能都是最新版本。');
    const notes = [];
    if (updates) notes.push(`发现 ${updates} 个可更新`);
    if (errors) notes.push(`${errors} 个检查失败`);
    if (localOnly) notes.push(`${localOnly} 个仅本地`);
    if (unmanaged) notes.push(`${unmanaged} 个依赖未代管`);
    job.message = notes.length ? notes.join(' · ') : '全部已是最新';
    await this.#save();
  }

  async #copyTree(source, destination, { includeGit = true, includeModules = false } = {}) {
    const skipped = new Set();
    if (!includeGit) skipped.add('.git');
    if (!includeModules) skipped.add('node_modules');
    await fsp.cp(source, destination, {
      recursive: true, force: true,
      filter: (src) => {
        if (src === source) return true;
        const rel = path.relative(source, src);
        return !rel.split(path.sep).some((part) => skipped.has(part));
      },
    });
  }

  async #applyTransforms(dir, skill) {
    const replacements = this.registry.transforms?.[skill.id]?.replacements;
    if (!replacements?.length) return;
    const visit = async (current) => {
      for (const entry of await fsp.readdir(current, { withFileTypes: true })) {
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) await visit(full);
        else if (entry.isFile()) {
          const stat = await fsp.stat(full);
          if (stat.size > 4 * 1024 * 1024) continue;
          const raw = await fsp.readFile(full);
          if (raw.includes(0)) continue;
          let text = raw.toString('utf8');
          let changed = false;
          for (const [from, to] of replacements) {
            if (text.includes(from)) { text = text.split(from).join(to); changed = true; }
          }
          if (changed) await fsp.writeFile(full, text, 'utf8');
        }
      }
    };
    await visit(dir);
  }

  async #execChecked(command, args, { cwd, job, timeoutMs, extraEnv = {} }) {
    if (this.testHooks?.runRuntime) return this.testHooks.runRuntime({ command, args, cwd, job, skill: this.activeSkill });
    const result = await this.#exec(command, args, { cwd, job, timeoutMs, env: this.#baseEnv(job, extraEnv) });
    this.#checkCancelled(job);
    if (result.code !== 0) {
      const detail = cleanOutput(result.stderr || result.stdout || `退出码 ${result.code}`, 800);
      throw new ButlerError(detail || '运行环境同步失败', 'DEPENDENCY_FAILED', 502);
    }
    return result;
  }

  async #syncRuntime(skill, dir, { job, oldFingerprint, force = false } = {}) {
    const runtime = skill.runtime || { type: 'none' };
    const expected = await this.#depsFingerprint(skill, dir);
    if (runtime.type === 'none' || runtime.type === 'discovered') return { fingerprint: expected, changed: false };
    if (runtime.type === 'python-shared') {
      if (!force && oldFingerprint === expected) return { fingerprint: expected, changed: false };
      const check = await this.#exec(this.pythonCommand, ['-c', `import ${runtime.modules.filter((m) => /^[a-zA-Z0-9_]+$/.test(m)).join(', ')}`], { job });
      if (check.code === 0) return { fingerprint: expected, changed: false };
      this.#log(job, 'info', '正在同步 Gorden 共用的 Python 图像依赖…', skill.id);
      await this.#execChecked(this.pythonCommand, ['-m', 'pip', 'install', '--disable-pip-version-check', '--no-input', 'Pillow', 'python-pptx', 'numpy', 'scipy'], { cwd: dir, job });
      return { fingerprint: expected, changed: true };
    }
    const missingMarkers = runtime.type === 'npm-ci'
      ? !this.#hasModules(path.join(dir, runtime.cwd || ''), runtime.required)
      : runtime.type === 'npm-packages'
        ? !this.#hasModules(dir, runtime.packages.map((item) => item.name))
        : false;
    if (!force && oldFingerprint === expected && !missingMarkers) return { fingerprint: expected, changed: false };
    if (runtime.type === 'pip') {
      this.#log(job, 'info', `正在同步 Python 依赖（${skill.title}）…`, skill.id);
      await this.#execChecked(this.pythonCommand, ['-m', 'pip', 'install', '-r', runtime.manifest, '--disable-pip-version-check', '--no-input'], { cwd: dir, job, timeoutMs: 10 * 60 * 1000 });
    } else if (runtime.type === 'npm-ci') {
      this.#log(job, 'info', `正在同步 Node 依赖（${skill.title}）…`, skill.id);
      await this.#execChecked(this.nodeCommand, [this.npmCli, 'ci', '--no-audit', '--no-fund'], { cwd: path.join(dir, runtime.cwd || ''), job, timeoutMs: 10 * 60 * 1000 });
    } else if (runtime.type === 'npm-packages') {
      this.#log(job, 'info', `正在同步 Bun 导出依赖（${skill.title}）…`, skill.id);
      await this.#execChecked(this.nodeCommand, [this.npmCli, 'install', '--no-save', '--package-lock=false', '--no-audit', '--no-fund', ...runtime.packages.map((item) => item.spec)], { cwd: dir, job, timeoutMs: 10 * 60 * 1000 });
    }
    return { fingerprint: expected, changed: true };
  }

  /**
   * Download the immutable source archive of the exact commit already
   * discovered by `git fetch`. Only Node built-ins and Windows' bundled tar
   * are used. The returned directory is the archive's single top-level tree.
   */
  async #downloadArchive(repo, targetRev, workDir, job) {
    if (!/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(repo.display || '') || !/^[0-9a-f]{40,64}$/i.test(targetRev || '')) {
      throw new ButlerError('上游仓库标识或提交号无效，无法安全下载归档。', 'ARCHIVE_INVALID');
    }
    const archivePath = `${workDir}.zip`;
    const url = `https://codeload.github.com/${repo.display}/zip/${targetRev}`;
    this.#log(job, 'info', `正在下载 ${repo.label || repo.display} 的新版本源码…`, job.currentId);
    await fsp.rm(workDir, { recursive: true, force: true });
    await fsp.mkdir(workDir, { recursive: true });
    try {
      // Use the system curl as a real child process: it can be cancelled with
      // the rest of the job tree and avoids proxy/redirect quirks of a bundled
      // runtime's fetch implementation on Windows.
      const systemCurl = path.join(this.env.SystemRoot || 'C:\\Windows', 'System32', 'curl.exe');
      const curlCommand = existsSync(systemCurl) ? systemCurl : 'curl';
      const downloaded = await this.#exec(curlCommand, [
        // Large skills can exceed 20 MiB. On slow but healthy links the old
        // four-minute cap deterministically truncated the archive even while
        // bytes were still arriving. Keep a stall guard, but allow 12 minutes.
        '--location', '--fail', '--silent', '--show-error', '--connect-timeout', '20', '--max-time', '720',
        '--speed-time', '45', '--speed-limit', '512',
        '--user-agent', 'dsh-skill-butler', '--output', archivePath, url,
      ], { cwd: workDir, job, timeoutMs: 750000 });
      if (job?.cancelRequested) throw new ButlerError('操作已取消', 'CANCELLED', 409);
      if (downloaded.code !== 0) throw new ButlerError(`下载上游源码归档失败：${cleanOutput(downloaded.stderr || downloaded.stdout || `退出码 ${downloaded.code}`, 350)}`, 'ARCHIVE_DOWNLOAD_FAILED');
      this.#checkCancelled(job);
      this.#log(job, 'info', `正在校验并解压 ${repo.label || repo.display} 归档…`, job.currentId);
      const systemTar = path.join(this.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
      const tarCommand = existsSync(systemTar) ? systemTar : 'tar';
      const extracted = await this.#exec(tarCommand, ['-xf', archivePath, '-C', workDir], { cwd: workDir, job, timeoutMs: 3 * 60 * 1000 });
      if (extracted.code !== 0) throw new ButlerError(`解压上游源码归档失败：${cleanOutput(extracted.stderr || extracted.stdout || `退出码 ${extracted.code}`, 450)}`, 'ARCHIVE_EXTRACT_FAILED');
      const folders = (await fsp.readdir(workDir, { withFileTypes: true })).filter((entry) => entry.isDirectory());
      if (folders.length !== 1) throw new ButlerError('上游源码归档结构异常，已中止更新。', 'ARCHIVE_INVALID');
      return path.join(workDir, folders[0].name);
    } finally {
      try { await fsp.rm(archivePath, { force: true }); } catch {}
    }
  }

  /**
   * Replace the deployed working tree with a fresh archive while retaining
   * Git metadata and installed node_modules for a direct-clone skill.
   */
  async #overlayArchive(archiveRoot, stageDir, preserve = []) {
    await fsp.mkdir(stageDir, { recursive: true });
    const keep = new Set(preserve);
    for (const entry of await fsp.readdir(stageDir)) {
      if (!keep.has(entry)) await fsp.rm(path.join(stageDir, entry), { recursive: true, force: true });
    }
    for (const entry of await fsp.readdir(archiveRoot)) {
      if (keep.has(entry)) continue;
      await fsp.rename(path.join(archiveRoot, entry), path.join(stageDir, entry));
    }
  }

  async #prepareRepoUpdate(repoName, repo, job) {
    if (repo.currentRev === repo.targetRev) return { ok: true, updated: false };
    // Partial clones update from an immutable archive in staging, so their
    // shared checkout (or installed checkout) never needs a lazy blob fetch.
    if (repo.partialClone) return { ok: true, updated: false };
    // Direct-clone skills are fast-forwarded inside their staging copy so the
    // live installation stays untouched until the new version is ready.
    if (repo.location === 'skill') return { ok: true, updated: false };
    if (repo.ahead > 0 || repo.dirty) {
      return { ok: false, error: repo.dirty ? '上游工作区存在未提交修改，已暂停更新' : '上游工作区存在本地提交，已暂停更新' };
    }
    this.#log(job, 'info', `正在快进 ${repo.label || repo.display} 上游仓库…`);
    const merge = await this.#git(['merge', '--ff-only', repo.targetRev], { cwd: repo.gitDir, job, allowFail: true });
    if (merge.code !== 0) return { ok: false, error: `上游仓库快进失败：${cleanOutput(merge.stderr || merge.stdout, 450)}` };
    repo.currentRev = repo.targetRev;
    this.#log(job, 'success', `${repo.label || repo.display} 上游仓库已快进到 ${shortRev(repo.targetRev)}`);
    return { ok: true, updated: true };
  }

  async #applyOneUpdate(skill, repo, info, job) {
    const id = skill.id;
    const installedDir = this.#installedDir(skill);
    const stageDir = path.join(this.stagingDir, job.id, id);
    // This short-lived sibling exists only during the directory swap. A failed
    // activation restores it; a successful update immediately discards it.
    const previousDir = `${stageDir}.previous`;
    const oldItem = this.state.items[id] ? { ...this.state.items[id] } : null;
    const oldRev = oldItem?.deployedRev || info.installedRev || repo.currentRev;
    const oldFingerprint = oldItem?.depsFingerprint;
    try {
      this.#checkCancelled(job);
      job.currentId = id;
      job.phase = '准备新版本';
      this.#log(job, 'info', `正在暂存 ${skill.title} 的新版本…`, id);
      await fsp.rm(stageDir, { recursive: true, force: true });
      await fsp.mkdir(path.dirname(stageDir), { recursive: true });
      let archiveWorkDir = null;
      let archiveRoot = null;
      let incremental = false;
      let incrementalError = null;
      if (repo.partialClone) {
        // Untransformed skills can be upgraded from the official Git tree by
        // fetching only changed blobs. Transformed skills (Gorden) and any
        // failed delta fall back to the complete, immutable commit archive.
        const canDelta = !this.registry.transforms?.[id]?.replacements?.length && /^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(repo.display || '');
        if (canDelta) {
          try {
            await this.#copyTree(installedDir, stageDir, { includeGit: true, includeModules: false });
            const cacheDir = path.join(this.dataDir, 'object-cache');
            const systemCurl = path.join(this.env.SystemRoot || 'C:\\Windows', 'System32', 'curl.exe');
            const curlCommand = existsSync(systemCurl) ? systemCurl : 'curl';
            await fsp.mkdir(cacheDir, { recursive: true });
            const run = async (args, options = {}) => {
              const result = await this.#exec(curlCommand, args, { cwd: cacheDir, job, ...options });
              this.#checkCancelled(job);
              return result;
            };
            const targetManifest = await fetchManifest(run, { cacheDir, repoName: skill.repo, display: repo.display, rev: repo.targetRev, log: (level, text) => this.#log(job, level, text, id) });
            const oldManifest = oldRev === repo.targetRev ? targetManifest : await fetchManifest(run, { cacheDir, repoName: skill.repo, display: repo.display, rev: oldRev, log: (level, text) => this.#log(job, level, text, id) });
            this.#checkCancelled(job);
            job.phase = '准备增量升级';
            await applyDelta({
              run, curlCommand, cacheDir, repoName: skill.repo, display: repo.display, rev: repo.targetRev, oldRev,
              oldManifest, newManifest: targetManifest, prefix: skill.subdir || '', stageDir, installedDir, job,
              log: (level, text) => this.#log(job, level, text, id),
            });
            incremental = true;
          } catch (error) {
            if (error?.code === 'CANCELLED' || job?.cancelRequested) throw new ButlerError('操作已取消', 'CANCELLED', 409);
            incrementalError = cleanOutput(error?.message || String(error), 180);
            this.#log(job, 'warn', `${skill.title} 增量升级未完成（${incrementalError}），自动回退官方完整归档…`, id);
            job.download = null;
            await fsp.rm(stageDir, { recursive: true, force: true });
          }
        }
        if (!incremental) {
          archiveWorkDir = `${stageDir}.archive`;
          try {
            archiveRoot = await this.#downloadArchive(repo, repo.targetRev, archiveWorkDir, job);
          } catch (error) {
            if (error?.code === 'CANCELLED') throw error;
            if (incrementalError) {
              const fallbackError = cleanOutput(error?.message || String(error), 300);
              throw new ButlerError(`增量升级失败：${incrementalError}；官方完整归档回退也失败：${fallbackError}`, 'UPDATE_FALLBACK_FAILED');
            }
            throw error;
          }
          this.#checkCancelled(job);
        }
      }
      if (incremental) {
        // The verified delta has already been applied to the staged copy.
      } else if (repo.location === 'skill' && !repo.partialClone) {
        await this.#copyTree(installedDir, stageDir, { includeGit: true, includeModules: true });
        this.#log(job, 'info', `${skill.title}：正在应用上游快进…`, id);
        const merge = await this.#git(['merge', '--ff-only', repo.targetRev], { cwd: stageDir, job, allowFail: true });
        if (merge.code !== 0) throw new ButlerError(`暂存区 Git 快进失败：${cleanOutput(merge.stderr || merge.stdout, 500)}`, 'STAGE_FAILED');
      } else if (repo.partialClone && repo.location === 'skill') {
        await this.#overlayArchive(archiveRoot, stageDir, ['.git', 'node_modules']);
        // The archive is the authoritative working tree. Keep the original
        // .git only as the marker/provenance of this partial clone; state.json
        // records the deployed commit because promisor objects are never
        // fetched during an update. node_modules is retained for npm ci.
        await this.#applyTransforms(stageDir, skill);
      } else if (repo.partialClone) {
        const payload = path.join(archiveRoot, ...(skill.subdir || '').split('/').filter(Boolean));
        if (!existsSync(payload)) throw new ButlerError(`上游仓库中找不到技能目录：${skill.subdir || '.'}`, 'SKILL_NOT_FOUND');
        await this.#overlayArchive(payload, stageDir);
        await this.#applyTransforms(stageDir, skill);
      } else {
        const source = path.join(repo.gitDir, ...(skill.subdir || '').split('/').filter(Boolean));
        if (!existsSync(source)) throw new ButlerError(`上游仓库中找不到技能目录：${skill.subdir || '.'}`, 'SKILL_NOT_FOUND');
        await this.#copyTree(source, stageDir, { includeGit: false, includeModules: false });
        await this.#applyTransforms(stageDir, skill);
      }
      if (!existsSync(path.join(stageDir, 'SKILL.md'))) throw new ButlerError('新版本的暂存目录缺少 SKILL.md，已中止；本地版本未改动。', 'INVALID_SKILL');
      this.#checkCancelled(job);
      job.phase = '同步运行环境';
      const synced = await this.#syncRuntime(skill, stageDir, { job, oldFingerprint });
      this.#checkCancelled(job);
      job.phase = '切换版本';
      await fsp.rm(previousDir, { recursive: true, force: true });
      await fsp.rename(installedDir, previousDir);
      try {
        if (this.testHooks.beforeStageActivate) await this.testHooks.beforeStageActivate({ installedDir, stageDir, previousDir, job, skill });
        await fsp.rename(stageDir, installedDir);
      } catch (error) {
        try { await fsp.rename(previousDir, installedDir); } catch {}
        throw error;
      }
      // The update is now live. Do not keep a historical snapshot on disk.
      await fsp.rm(previousDir, { recursive: true, force: true });
      const newItem = { ...(oldItem || {}), deployedRev: repo.targetRev, depsFingerprint: synced.fingerprint, installedAt: oldItem?.installedAt || new Date().toISOString(), lastSyncedAt: new Date().toISOString() };
      this.state.items[id] = newItem;
      this.state.lastCheck[id] = { checkedAt: new Date().toISOString(), status: 'current', installedRev: repo.targetRev, latestRev: repo.targetRev, branch: repo.branch, remoteBranch: repo.remoteBranch, behind: 0, ahead: 0, dirty: false, error: null };
      this.#log(job, 'success', `已更新 ${skill.title}：${shortRev(oldRev)} → ${shortRev(repo.targetRev)}${synced.changed ? '，运行依赖已同步' : ''}`, id);
      await this.#save();
      return { ok: true, id, status: 'updated', fromRev: oldRev, toRev: repo.targetRev, dependenciesUpdated: synced.changed };
    } catch (error) {
      if (error?.code === 'CANCELLED') throw error;
      const message = cleanOutput(error?.message || String(error), 650) || '更新失败';
      this.#log(job, 'error', `${skill.title} 更新失败：${message}`, id);
      return { ok: false, id, status: 'failed', error: message };
    } finally {
      job.currentId = null;
      // Everything under this job's private staging directory is disposable:
      // the staged copy, archive work area and transient previous-version copy.
      try { await fsp.rm(path.dirname(stageDir), { recursive: true, force: true }); } catch {}
    }
  }

  #reusableInspection(id) {
    if (!(this.updateReuseMs > 0)) return null;
    const info = this.state.lastCheck[id];
    if (!info || info.status !== 'available' || typeof info.partialClone !== 'boolean') return null;
    const checkedMs = Date.parse(info.checkedAt || '');
    const ageMs = Date.now() - checkedMs;
    if (!Number.isFinite(ageMs) || ageMs < 0 || ageMs > this.updateReuseMs) return null;
    if (!info.latestRev || !info.installedRev) return null;
    const skill = this.#skill(id);
    if (!skill.repo) return null;
    const base = this.#repo(skill.repo);
    return {
      ok: true, info, skill, ageMs,
      repo: {
        repoName: skill.repo, gitDir: base.gitDir, location: base.location, display: base.display,
        label: base.label || base.display, currentRev: info.currentRev || info.installedRev,
        targetRev: info.latestRev, branch: info.branch, remoteBranch: info.remoteBranch,
        ahead: info.ahead || 0, behind: info.behind || 1, dirty: Boolean(info.dirty),
        partialClone: info.partialClone, reusedInspection: true,
      },
    };
  }

  async #runUpdateJob(job, rawIds) {
    await this.init();
    await this.#discoverSkills({ force: true, job });
    // An empty update request is the top-level "update available" action.
    // Resolve it from the last check instead of rechecking every installed
    // skill. Individual cards pass their own id explicitly.
    const ids = this.#normalizeIds(rawIds, { availableOnly: true });
    job.progress.total = ids.length;
    if (ids.length === 0) {
      job.progress.done = 0;
      job.phase = '无需更新';
      job.message = '没有已发现的可更新技能';
      this.#log(job, 'info', '没有已发现的可更新技能；请先检查更新。');
      return;
    }
    this.#log(job, 'info', `定向更新：处理 ${ids.length} 个已知可更新的技能。`);
    // A check immediately followed by an update already resolved the remote
    // commits and branch state. Reuse that short-lived snapshot to avoid
    // paying for every network round trip twice. Expired snapshots, old state
    // without route metadata, and any non-available entry are checked afresh.
    const checked = new Map();
    const toRefresh = [];
    let oldestAge = 0;
    for (const id of ids) {
      const cached = this.#reusableInspection(id);
      if (cached) {
        checked.set(id, cached);
        oldestAge = Math.max(oldestAge, cached.ageMs);
      } else toRefresh.push(id);
    }
    if (toRefresh.length) {
      if (checked.size) this.#log(job, 'info', `${checked.size} 个技能沿用最近的检查结果；复查其余 ${toRefresh.length} 个目标的线路与版本。`);
      const refreshed = await this.#checkSkills(job, toRefresh, { total: ids.length });
      for (const [id, entry] of refreshed.checked) checked.set(id, entry);
    } else {
      job.phase = '准备更新';
      job.progress.total = ids.length;
      job.progress.done = 0;
      this.#log(job, 'info', `复用 ${Math.max(1, Math.round(oldestAge / 1000))} 秒内的检查结果，直接准备更新，跳过重复的上游查询。`);
    }
    const actionable = [];
    const outcomes = new Map();
    for (const id of ids) {
      const entry = checked.get(id);
      if (!entry?.ok) {
        outcomes.set(id, { ok: false, id, status: 'failed', error: entry?.info?.error || '无法查询上游' });
        continue;
      }
      if (entry.local) { outcomes.set(id, { ok: true, id, status: 'local' }); continue; }
      if (entry.info.status === 'available') actionable.push(entry);
      else if (entry.info.status === 'blocked' || entry.info.status === 'dirty') outcomes.set(id, { ok: false, id, status: 'skipped', error: entry.info.error });
    }
    const groups = new Map();
    for (const entry of actionable) {
      if (!groups.has(entry.skill.repo)) groups.set(entry.skill.repo, []);
      groups.get(entry.skill.repo).push(entry);
    }
    job.results = [];
    let completed = 0;
    this.#log(job, 'info', groups.size ? `发现 ${actionable.length} 个技能可更新，开始逐个应用。` : '所有技能已在最新提交，检查运行环境…');
    job.progress.done = 0;
    for (const [repoName, entries] of groups) {
      this.#checkCancelled(job);
      const repo = entries[0].repo;
      let prepared;
      try {
        job.phase = `更新 ${repo.label || repo.display}`;
        prepared = await this.#prepareRepoUpdate(repoName, repo, job);
      } catch (error) {
        if (error?.code === 'CANCELLED') throw error;
        prepared = { ok: false, error: cleanOutput(error?.message || String(error), 650) };
      }
      if (!prepared.ok) {
        for (const entry of entries) {
          this.#log(job, 'warn', `${entry.skill.title} 未更新：${prepared.error}`, entry.skill.id);
          outcomes.set(entry.skill.id, { ok: false, id: entry.skill.id, status: 'skipped', error: prepared.error });
          job.progress.done += 1;
        }
        continue;
      }
      for (const entry of entries) {
        this.#checkCancelled(job);
        const result = await this.#applyOneUpdate(entry.skill, entry.repo, entry.info, job);
        outcomes.set(entry.skill.id, result);
        if (result.ok) {
          this.#log(job, 'info', `重启相关对话后即可使用 ${entry.skill.title} 的新版本。`, entry.skill.id);
          completed += 1;
        }
        job.progress.done += 1;
      }
    }
    // Dependency repair: the user should not need a terminal when node_modules
    // was removed or a lockfile changed while the git checkout is already current.
    for (const id of ids) {
      if (outcomes.has(id)) continue;
      this.#checkCancelled(job);
      const skill = this.#skill(id);
      const status = await this.#runtimeStatus(skill);
      if (status.state === 'ready') { outcomes.set(id, { ok: true, id, status: 'current' }); job.progress.done += 1; continue; }
      if (status.state === 'unmanaged') { outcomes.set(id, { ok: true, id, status: 'unmanaged' }); job.progress.done += 1; continue; }
      try {
        job.currentId = id; job.phase = '补齐运行环境';
        this.#log(job, 'info', `${skill.title} 已在最新提交，正在补齐运行环境…`, id);
        const synced = await this.#syncRuntime(skill, this.#installedDir(skill), { job, oldFingerprint: this.state.items[id]?.depsFingerprint, force: true });
        this.state.items[id] = { ...this.state.items[id], depsFingerprint: synced.fingerprint };
        this.#log(job, 'success', `${skill.title} 的运行环境已就绪。`, id);
        outcomes.set(id, { ok: true, id, status: synced.changed ? 'repaired' : 'current' });
      } catch (error) {
        if (error?.code === 'CANCELLED') throw error;
        const message = cleanOutput(error?.message || String(error), 650) || '运行环境同步失败';
        this.#log(job, 'error', `${skill.title} 的运行环境同步失败：${message}`, id);
        outcomes.set(id, { ok: false, id, status: 'failed', error: message });
      } finally { job.currentId = null; job.progress.done += 1; }
    }
    job.results = ids.map((id) => outcomes.get(id) || { ok: false, id, status: 'failed', error: '未处理' });
    job.progress.done = ids.length;
    const updated = job.results.filter((r) => r.status === 'updated').length;
    const repaired = job.results.filter((r) => r.status === 'repaired').length;
    const current = job.results.filter((r) => r.status === 'current').length;
    const local = job.results.filter((r) => r.status === 'local').length;
    const unmanaged = job.results.filter((r) => r.status === 'unmanaged').length;
    const failed = job.results.filter((r) => !r.ok).length;
    job.phase = failed ? (failed === ids.length ? '更新失败' : '部分完成') : '更新完成';
    const parts = [];
    if (updated) parts.push(`${updated} 个已更新`);
    if (repaired) parts.push(`${repaired} 个运行环境已修复`);
    if (current) parts.push(`${current} 个已是最新`);
    if (local) parts.push(`${local} 个仅本地未更新`);
    if (unmanaged) parts.push(`${unmanaged} 个外部依赖未代管`);
    if (failed) parts.push(`${failed} 个未完成`);
    job.message = parts.join(' · ') || '没有需要处理的技能';
    this.#log(job, failed ? 'warn' : 'success', `一键更新结束：${job.message}。`);
    await this.#save();
  }

}

export function createEngine(options = {}) {
  return new ButlerEngine(options);
}
