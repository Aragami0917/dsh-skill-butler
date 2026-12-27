// Low-bandwidth GitHub transport. Try official raw first; when the network is
// slow or a connection stalls, fall back automatically to public read-only
// mirrors. Third-party responses are only transport: every byte must pass the
// Git blob-SHA verification from the official commit tree before it is used.
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import * as fsp from 'node:fs/promises';
import path from 'node:path';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const CHUNK = 256 * 1024;
// CDNs rate-limit bursts. Six workers still saturate slow links while leaving
// enough request spacing for jsDelivr to answer every file without HTTP 429.
const CONCURRENCY = 6;
const DIRECT_PROBE_SECONDS = 12;
const BLOB_API_MAX_BYTES = 100 * 1024 * 1024;
const API_BLOCK_PATTERN = /(?:HTTP[^\n]*403|returned error:\s*403|API rate limit|rate limit exceeded)/i;

export class TransferError extends Error {
  constructor(message, code = 'TRANSFER_FAILED') { super(message); this.name = 'TransferError'; this.code = code; }
}

export function parseTree(document) {
  if (!document || document.message) throw new TransferError(`GitHub API：${document?.message || '无效响应'}`, 'MANIFEST_FAILED');
  if (!Array.isArray(document.tree) || document.truncated) throw new TransferError('GitHub 返回了不完整的目录树', 'MANIFEST_FAILED');
  return document.tree.filter((entry) => entry.type === 'blob');
}

export function gitBlobHash(buffer) {
  return createHash('sha1').update(`blob ${buffer.length}\0`).update(buffer).digest('hex');
}

/** Compare two verified Git trees below a skill directory. */
export function planDelta(repoName, rev, oldManifest, newManifest, prefix = '') {
  const norm = prefix.replace(/^\/+|\/+$/g, '');
  const scope = norm ? `${norm}/` : '';
  const oldByPath = new Map();
  for (const entry of parseTree(oldManifest)) if (entry.path.startsWith(scope)) oldByPath.set(entry.path.slice(scope.length), entry);
  const localBySha = new Map();
  for (const entry of oldByPath.values()) if (!localBySha.has(entry.sha)) localBySha.set(entry.sha, entry);
  const wanted = new Map();
  const reused = [];
  for (const entry of parseTree(newManifest)) {
    if (!entry.path.startsWith(scope)) continue;
    const rel = entry.path.slice(scope.length);
    if (!rel || rel.split('/').includes('..') || rel.startsWith('/') || rel.includes('\\')) throw new TransferError('上游目录树包含不安全的路径', 'UNSAFE_PATH');
    if (oldByPath.get(rel)?.sha === entry.sha) continue;
    // A rename with the same Git blob needs no network transfer at all.
    if (localBySha.get(entry.sha) && oldByPath.has(localBySha.get(entry.sha).path.slice(scope.length))) reused.push({ ...entry, rel, from: localBySha.get(entry.sha).path.slice(scope.length) });
    else wanted.set(rel, { ...entry, rel });
  }
  const removed = [];
  const newPaths = new Set(parseTree(newManifest).map((e) => e.path));
  for (const rel of oldByPath.keys()) if (!newPaths.has(`${scope}${rel}`)) removed.push(rel);
  return { repoName, rev, changes: [...wanted.values()], reused, removed };
}

export async function fetchManifest(run, { cacheDir, repoName, display, rev, log }) {
  const dir = path.join(cacheDir, repoName);
  const file = path.join(dir, `${rev}.json`);
  try {
    const parsed = JSON.parse(await fsp.readFile(file, 'utf8')); parseTree(parsed); return parsed;
  } catch {}
  await fsp.mkdir(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  const url = `https://api.github.com/repos/${display}/git/trees/${rev}?recursive=1`;
  log?.('info', `读取官方版本清单 ${display}@${rev.slice(0, 7)}（失败时自动重试）…`);
  const result = await run(['--location', '--fail', '--silent', '--show-error', '--compressed', '--connect-timeout', '15', '--max-time', '100', '--retry', '4', '--retry-all-errors', '--retry-delay', '1', '--user-agent', 'dsh-skill-butler', '--header', 'Accept: application/vnd.github+json', '--output', tmp, url], { timeoutMs: 120000 });
  if (result.code !== 0) {
    await fsp.rm(tmp, { force: true }); throw new TransferError(`读取版本清单失败：${(result.stderr || result.stdout || `退出码 ${result.code}`).split('\n')[0].slice(0, 180)}`, 'MANIFEST_FAILED');
  }
  let parsed;
  try { parsed = JSON.parse(await fsp.readFile(tmp, 'utf8')); parseTree(parsed); } catch (error) { await fsp.rm(tmp, { force: true }); throw new TransferError(`版本清单无效：${error.message}`, 'MANIFEST_FAILED'); }
  await fsp.rename(tmp, file);
  return parsed;
}

/**
 * Download and apply an incremental tree delta to an already staged snapshot.
 * Returns { files, bytes, reused, removed, cached }.
 */
export async function applyDelta({ run, curlCommand, cacheDir, repoName, display, rev, oldRev, oldManifest, newManifest, prefix, stageDir, installedDir, job, log, concurrency = CONCURRENCY }) {
  const plan = planDelta(repoName, rev, oldManifest, newManifest, prefix);
  const blobsDir = path.join(cacheDir, 'blobs');
  const partsDir = path.join(cacheDir, 'parts');
  await fsp.mkdir(blobsDir, { recursive: true }); await fsp.mkdir(partsDir, { recursive: true });
  const tasks = [];
  let totalBytes = 0;
  for (const change of plan.changes) {
    if (!Number.isSafeInteger(change.size) || change.size < 0 || !/^[0-9a-f]{40}$/i.test(change.sha)) throw new TransferError('版本清单含无效文件信息', 'MANIFEST_FAILED');
    const final = path.join(blobsDir, change.sha);
    let cached = false;
    try { const exist = await fsp.readFile(final); if (gitBlobHash(exist) === change.sha) cached = true; else await fsp.rm(final, { force: true }); } catch {}
    const pieces = [];
    if (!cached) for (let start = 0; start < change.size || (change.size === 0 && pieces.length === 0); start += CHUNK) {
      const end = Math.min(change.size - 1, start + CHUNK - 1);
      pieces.push({ start, end, index: pieces.length, length: change.size === 0 ? 0 : end - start + 1, file: path.join(partsDir, `${change.sha}.${pieces.length}.part`) });
      if (change.size === 0) break;
    }
    tasks.push({ change, final, cached, pieces }); totalBytes += change.size;
  }
  let doneBytes = 0; let completed = 0; let lastPublish = 0;
  for (const t of tasks) {
    if (t.cached) { doneBytes += t.change.size; completed += 1; continue; }
    for (const piece of t.pieces) {
      try { if (piece.length > 0 && (await fsp.stat(piece.file)).size === piece.length) doneBytes += piece.length; } catch {}
    }
  }
  const publish = (force = false) => {
    if (!force && Date.now() - lastPublish < 220) return; lastPublish = Date.now();
    if (job) {
      job.download = { kind: 'delta', files: tasks.length, completed, bytesTotal: totalBytes, bytesDone: doneBytes, percent: totalBytes ? Math.round(doneBytes * 100 / totalBytes) : 100 };
      job.phase = `下载增量 ${job.download.percent}%`;
    }
  };
  log?.('info', `差分升级：${tasks.filter((t) => !t.cached).length} 个变更文件，${(tasks.reduce((sum, t) => sum + (t.cached ? 0 : t.change.size), 0) / 1048576).toFixed(1)} MiB；${completed} 个已命中本地缓存；官方直连优先，慢时自动切换校验镜像。`);
  publish(true);
  let failure = null;
  let directSlow = false;
  let directNoticeLogged = false;
  let apiUnavailable = false;
  let apiNoticeLogged = false;
  const unavailableApi = (result) => API_BLOCK_PATTERN.test(`${result?.stderr || ''}\n${result?.stdout || ''}`);
  const markApiUnavailable = () => {
    if (apiUnavailable) return;
    apiUnavailable = true;
    if (!apiNoticeLogged) {
      apiNoticeLogged = true;
      log?.('warn', 'GitHub API 当前额度或权限不可用，停止继续消耗该线路；优先使用不占 API 额度的校验镜像。');
    }
  };
  // Remember which transports actually worked during this job. A healthy CDN
  // keeps serving later files without spending API quota; after repeated
  // stalls, the verified GitHub API is tried earlier for small files too.
  const routeHealth = new Map();
  const routeScore = (name) => { const value = routeHealth.get(name); return value ? value.ok - value.fail : 0; };
  const recordRoute = (name, ok) => {
    const value = routeHealth.get(name) || { ok: 0, fail: 0 };
    if (ok) value.ok += 1; else value.fail += 1;
    routeHealth.set(name, value);
  };
  // Range-capable mirrors are unreliable for some large files. The official
  // Git Blob API returns the whole object; accept it only after verifying its
  // Git blob SHA before publishing it to the cache.
  const fetchWholeBlob = async (task) => {
    const change = task.change;
    if (failure || apiUnavailable || change.size <= 0 || change.size > BLOB_API_MAX_BYTES) return false;
    if (task.wholeTried) return false;
    task.wholeTried = true;
    if (job?.cancelRequested) throw new TransferError('操作已取消', 'CANCELLED');
    const temp = `${task.final}.${process.pid}.blob`;
    const url = `https://api.github.com/repos/${display}/git/blobs/${change.sha}`;
    log?.('info', `${path.basename(change.path)} 的大文件分片通道不可用，尝试 GitHub Blob API 整文件校验下载…`);
    try {
      const result = await run([
        '--silent', '--show-error', '--location', '--fail', '--connect-timeout', '8', '--max-time', '160',
        '--speed-time', '30', '--speed-limit', '1024', '--header', 'Accept: application/vnd.github.raw+json',
        '--user-agent', 'dsh-skill-butler', '--output', temp, url,
      ], { timeoutMs: 168000 });
      if (job?.cancelRequested) throw new TransferError('操作已取消', 'CANCELLED');
      if (result.code !== 0) {
        if (unavailableApi(result)) markApiUnavailable();
        return false;
      }
      let bytes;
      try { bytes = await fsp.readFile(temp); } catch { return false; }
      if (bytes.length !== change.size || gitBlobHash(bytes) !== change.sha) {
        throw new TransferError(`大文件完整性校验失败：${change.rel}`, 'INTEGRITY_FAILED');
      }
      await fsp.rename(temp, task.final);
      let recovered = 0;
      for (const piece of task.pieces) {
        let present = false;
        if (piece.length > 0) try { present = (await fsp.stat(piece.file)).size === piece.length; } catch {}
        if (!present) recovered += piece.length;
        await fsp.rm(piece.file, { force: true });
      }
      doneBytes += recovered; completed += 1; publish(true);
      log?.('success', `GitHub Blob API 整文件回退成功：${path.basename(change.path)}（${(change.size / 1024).toFixed(0)} KiB，SHA 已校验）`);
      return true;
    } finally {
      await fsp.rm(temp, { force: true }).catch(() => {});
    }
  };
  const fetchPart = async (task, piece) => {
    const change = task.change;
    if (failure) return;
    if (job?.cancelRequested) throw new TransferError('操作已取消', 'CANCELLED');
    if (piece.length > 0) { try { if ((await fsp.stat(piece.file)).size === piece.length) return 'part'; } catch {} }
    const encoded = change.path.split('/').map(encodeURIComponent).join('/');
    const direct = `https://raw.githubusercontent.com/${display}/${rev}/${encoded}`;
    // Official raw is always tried first. Its short probe fails fast on a dead
    // connection, after which remaining work prefers read-only mirrors. Once
    // mirrors are also exhausted, a longer official request is the last fallback.
    const apiSource = { url: `https://api.github.com/repos/${display}/contents/${encoded}?ref=${rev}`, headers: ['--header', 'Accept: application/vnd.github.raw+json'], maxTime: 40, connect: 8 };
    const cdn = { url: `https://cdn.jsdelivr.net/gh/${display}@${rev}/${encoded}`, maxTime: 48, connect: 8, mirror: 'jsDelivr' };
    const proxy = { url: `https://gh-proxy.com/${direct}`, maxTime: 48, connect: 8, mirror: 'gh-proxy' };
    const apiAllowed = !apiUnavailable && task.pieces.length === 1 && change.size <= 220 * 1024;
    const mirrors = [
      cdn,
      proxy,
      ...(apiAllowed ? [{ ...apiSource, mirror: 'GitHub API' }] : []),
      { ...cdn, maxTime: 65, connect: 10 },
      { ...proxy, maxTime: 65, connect: 10 },
    ].map((source, index) => ({ source, index }))
      .sort((a, b) => routeScore(b.source.mirror) - routeScore(a.source.mirror) || a.index - b.index)
      .map(({ source }) => source);
    const official = { url: direct, official: true, maxTime: DIRECT_PROBE_SECONDS, connect: 5, speedTime: 5, speedLimit: 8192 };
    const sources = directSlow
      ? [...mirrors, { ...official, maxTime: 75, connect: 10, speedTime: 10, speedLimit: 4096 }]
      : [official, ...mirrors, { ...official, maxTime: 75, connect: 10, speedTime: 10, speedLimit: 4096 }];
    for (let attempt = 1; attempt <= sources.length; attempt += 1) {
      if (job?.cancelRequested) throw new TransferError('操作已取消', 'CANCELLED');
      if (failure) return;
      const source = sources[attempt - 1];
      const args = ['--silent', '--show-error', '--location', '--fail', '--connect-timeout', String(source.connect), '--max-time', String(source.maxTime)];
      if (source.speedTime) args.push('--speed-time', String(source.speedTime), '--speed-limit', String(source.speedLimit));
      if (change.size > 0) args.push('--range', `${piece.start}-${piece.end}`);
      if (source.headers) args.push(...source.headers);
      args.push('--user-agent', 'dsh-skill-butler', '--output', piece.file, source.url);
      const result = await run(args, { timeoutMs: (source.maxTime + 4) * 1000 });
      if (job?.cancelRequested) throw new TransferError('操作已取消', 'CANCELLED');
      if (result.code === 0) {
        let actual = -1; try { actual = (await fsp.stat(piece.file)).size; } catch {}
        if (actual === piece.length) {
          // Only the final whole-file Git SHA check decides whether a route
          // delivered trustworthy bytes. Do not reward same-sized poison.
          piece.servedBy = source.mirror || null;
          return 'part';
        }
      }
      if (source.mirror === 'GitHub API' && unavailableApi(result)) markApiUnavailable();
      if (source.mirror) recordRoute(source.mirror, false);
      const officialProbeFailed = source.official && !directSlow;
      if (officialProbeFailed) {
        directSlow = true;
        if (!directNoticeLogged) { directNoticeLogged = true; log?.('info', '官方直连响应较慢，自动切换加速镜像；下载内容仍会逐文件校验，无需手动开启 VPN。'); }
      }
      await fsp.rm(piece.file, { force: true });
      if (officialProbeFailed && !apiAllowed && await fetchWholeBlob(task)) return 'whole';
      if (attempt < sources.length) { log?.('warn', `下载分片换源重试 ${attempt}/${sources.length - 1}：${path.basename(change.path)} @ ${piece.start}${source.mirror ? `（${source.mirror}）` : ''}`); await sleep(250 * attempt); }
    }
    // jsDelivr occasionally throttles a burst for a second or two. Do not let
    // one transient response discard the whole update: cool down and retry a
    // small number of times. Every response still passes the final Git SHA
    // check before it can enter the cache or staging tree.
    for (const [round, delay] of [[1, 600], [2, 1400], [3, 2800]]) {
      if (job?.cancelRequested) throw new TransferError('操作已取消', 'CANCELLED');
      if (failure) return;
      await sleep(delay);
      const retry = { ...cdn, maxTime: 42, connect: 8 };
      if (job?.cancelRequested) throw new TransferError('操作已取消', 'CANCELLED');
      log?.('warn', `线路暂时限流，等待后重试 ${round}/3：${path.basename(change.path)} @ ${piece.start}（jsDelivr）`);
      const args = ['--silent', '--show-error', '--location', '--fail', '--connect-timeout', String(retry.connect), '--max-time', String(retry.maxTime)];
      if (change.size > 0) args.push('--range', `${piece.start}-${piece.end}`);
      args.push('--user-agent', 'dsh-skill-butler', '--output', piece.file, retry.url);
      const result = await run(args, { timeoutMs: (retry.maxTime + 4) * 1000 });
      if (job?.cancelRequested) throw new TransferError('操作已取消', 'CANCELLED');
      if (result.code === 0) {
        let actual = -1; try { actual = (await fsp.stat(piece.file)).size; } catch {}
        if (actual === piece.length) { piece.servedBy = 'jsDelivr'; return 'part'; }
      }
      recordRoute('jsDelivr', false);
      await fsp.rm(piece.file, { force: true });
    }
    if (!failure && !apiAllowed && !apiUnavailable && await fetchWholeBlob(task)) return 'whole';
    return false;
  };
  let cursor = 0;
  const worker = async () => {
    while (!failure) {
      const task = tasks[cursor++]; if (!task) return;
      if (task.cached) continue;
      // Once the official range path is known to be slow, avoid repeating its
      // failed probe for every part of a large file: the official Blob API is
      // usually much faster and still verifies the same Git object hash.
      if (directSlow && (task.pieces.length > 1 || task.change.size > 220 * 1024)) {
        if (await fetchWholeBlob(task)) continue;
        if (failure) return;
      }
      let whole = false;
      for (const piece of task.pieces) {
        if (failure) return;
        const wasPresent = piece.length > 0 && existsSync(piece.file);
        const result = await fetchPart(task, piece);
        if (failure) return;
        if (result === 'whole') { whole = true; break; }
        if (!result) { failure = new TransferError(`下载校验失败：${task.change.path}（分片 ${piece.index + 1}/${task.pieces.length}）`, 'DOWNLOAD_FAILED'); return; }
        if (result && !wasPresent && piece.length > 0) { doneBytes += piece.length; publish(); }
      }
      if (whole) continue;
      if (failure) return;
      const temp = `${task.final}.${process.pid}.assembling`;
      const hash = createHash('sha1'); hash.update(`blob ${task.change.size}\0`);
      if (task.change.size > 0) {
        const out = await fsp.open(temp, 'w');
        try { for (const piece of task.pieces) { const bytes = await fsp.readFile(piece.file); if (bytes.length !== piece.length) throw new TransferError(`分片长度异常：${task.change.path}`, 'INTEGRITY_FAILED'); hash.update(bytes); await out.write(bytes); } } finally { await out.close(); }
      } else await fsp.writeFile(temp, '');
      const actual = hash.digest('hex');
      if (actual !== task.change.sha) { await fsp.rm(temp, { force: true }); for (const piece of task.pieces) await fsp.rm(piece.file, { force: true }); throw new TransferError(`文件完整性校验失败：${task.change.path}`, 'INTEGRITY_FAILED'); }
      await fsp.rename(temp, task.final);
      for (const piece of task.pieces) if (piece.servedBy) recordRoute(piece.servedBy, true);
      for (const piece of task.pieces) await fsp.rm(piece.file, { force: true });
      completed += 1; publish(true);
    }
  };
  try { await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, tasks.length)) }, () => worker().catch((error) => { failure ||= error; }))); } catch (error) { failure ||= error; }
  if (job?.cancelRequested || failure?.code === 'CANCELLED') throw new TransferError('操作已取消', 'CANCELLED');
  if (failure) throw failure;
  // Apply only after every byte passed verification, so a failed transfer
  // cannot leave a half-updated stage. The live installation is never touched.
  const writeTarget = async (rel, source) => {
    const dest = path.join(stageDir, ...rel.split('/'));
    const resolved = path.resolve(dest); if (!resolved.startsWith(path.resolve(stageDir) + path.sep)) throw new TransferError('不安全的写入路径', 'UNSAFE_PATH');
    await fsp.mkdir(path.dirname(dest), { recursive: true }); await fsp.rm(dest, { recursive: true, force: true }); await fsp.copyFile(source, dest);
  };
  for (const task of tasks) await writeTarget(task.change.rel, task.final);
  for (const item of plan.reused) await writeTarget(item.rel, path.join(installedDir, ...item.from.split('/')));
  for (const rel of plan.removed) { const target = path.join(stageDir, ...rel.split('/')); if (path.resolve(target).startsWith(path.resolve(stageDir) + path.sep)) await fsp.rm(target, { recursive: true, force: true }); }
  if (job) { job.phase = '应用已验证的增量文件'; job.download = { kind: 'delta', files: tasks.length, completed: tasks.length, bytesTotal: totalBytes, bytesDone: totalBytes, percent: 100 }; }
  log?.('success', `增量内容已校验：${tasks.length} 个文件，${(totalBytes / 1048576).toFixed(1)} MiB，${plan.removed.length} 个旧文件移除${plan.reused.length ? `，${plan.reused.length} 个重命名复用` : ''}。`);
  return { files: tasks.length, bytes: totalBytes, reused: plan.reused.length, removed: plan.removed.length, cached: tasks.filter((t) => t.cached).length };
}
