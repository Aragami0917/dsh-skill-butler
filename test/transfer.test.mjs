import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, rm, access } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseTree, gitBlobHash, planDelta, applyDelta, TransferError } from '../transfer.js';

const exists = async (p) => access(p).then(() => true, () => false);
const tmp = await mkdtemp(path.join(os.tmpdir(), 'skb-transfer-'));
try {
  assert.equal(gitBlobHash(Buffer.from('hello\n')), 'ce013625030ba8dba906f756967f9e9ca394464a');
  assert.throws(() => parseTree({ tree: [], truncated: true }), /不完整/);
  const oldText = Buffer.from('old\n'), changed = Buffer.alloc(600 * 1024 + 19); for (let i = 0; i < changed.length; i++) changed[i] = (i * 31) & 255;
  const added = Buffer.from('new file\n'), same = Buffer.from('same\n');
  const blob = (p, data, mode = '100644') => ({ path: p, mode, type: 'blob', sha: gitBlobHash(data), size: data.length });
  const old = { truncated: false, tree: [blob('.github/workflow.yml', Buffer.from('outside')), blob('skills/demo/keep.md', same), blob('skills/demo/change.bin', oldText), blob('skills/demo/removed.md', Buffer.from('bye')), blob('skills/demo/old-name.md', added)] };
  const now = { truncated: false, tree: [blob('.github/workflow.yml', Buffer.from('outside2')), blob('skills/demo/keep.md', same), blob('skills/demo/change.bin', changed, '100755'), blob('skills/demo/added.md', added), blob('skills/demo/new-name.md', added)] };
  const plan = planDelta('demo', 'b'.repeat(40), old, now, 'skills/demo');
  assert.deepEqual(plan.changes.map((x) => x.rel).sort(), ['change.bin']);
  assert.deepEqual(plan.reused.map((x) => [x.from, x.rel]).sort(), [['old-name.md', 'added.md'], ['old-name.md', 'new-name.md']]);
  assert.deepEqual(plan.removed.sort(), ['old-name.md', 'removed.md']);
  const installed = path.join(tmp, 'installed'), stage = path.join(tmp, 'stage'), cacheDir = path.join(tmp, 'cache');
  await mkdir(path.join(installed, 'skills', 'demo'), { recursive: true }); await mkdir(stage, { recursive: true });
  for (const [name, data] of [['keep.md', same], ['change.bin', oldText], ['removed.md', Buffer.from('bye')], ['old-name.md', added]]) { await writeFile(path.join(installed, 'skills', 'demo', name), data); await writeFile(path.join(stage, name), data); }
  const contents = new Map([['skills/demo/change.bin', changed], ['skills/demo/added.md', added]]);
  let calls = 0, failIntegrity = false; const officialUrls = [];
  const run = async (args) => {
    calls += 1; const output = args[args.indexOf('--output') + 1]; const rangeAt = args.indexOf('--range'); const url = args.at(-1); const rel = decodeURIComponent(url.split('/').slice(6).join('/'));
    officialUrls.push(url);
    const data = contents.get(rel); if (!data) return { code: 22, stdout: '', stderr: 'HTTP 404' };
    let part = data; if (rangeAt >= 0) { const [a, b] = args[rangeAt + 1].split('-').map(Number); part = data.subarray(a, b + 1); } if (failIntegrity) part = Buffer.from(part).fill(0);
    await writeFile(output, part); return { code: 0, stdout: '', stderr: '' };
  };
  const base = { run, cacheDir, repoName: 'demo', display: 'demo/demo', rev: 'b'.repeat(40), oldRev: 'a'.repeat(40), oldManifest: old, newManifest: now, prefix: 'skills/demo', installedDir: path.join(installed, 'skills', 'demo'), stageDir: stage };
  const first = await applyDelta(base); assert.equal(first.files, 1); assert.equal(first.reused, 2); assert.equal(first.cached, 0); assert.equal(first.removed, 2); assert.ok(calls >= Math.ceil(changed.length / (256 * 1024)));
  assert.ok(officialUrls.every((url) => url.startsWith('https://raw.githubusercontent.com/')), 'official raw must be tried first when it is healthy');
  const actualChanged = await readFile(path.join(stage, 'change.bin'));
  const cacheChanged = await readFile(path.join(cacheDir, 'blobs', gitBlobHash(changed)));
  assert.equal(actualChanged.length, changed.length, `unexpected stage content ${JSON.stringify(actualChanged.toString('utf8').slice(0, 20))}; cacheLen=${cacheChanged.length}; cacheHash=${gitBlobHash(cacheChanged)}; wanted=${gitBlobHash(changed)}`); assert.equal(gitBlobHash(actualChanged), gitBlobHash(changed));
  assert.deepEqual(await readFile(path.join(stage, 'new-name.md')), added);
  assert.deepEqual(await readFile(path.join(stage, 'keep.md')), same);
  assert.equal(await exists(path.join(stage, 'old-name.md')), false);
  assert.equal(await exists(path.join(stage, 'removed.md')), false);
  assert.equal(gitBlobHash(await readFile(path.join(cacheDir, 'blobs', gitBlobHash(changed)))), gitBlobHash(changed));
  // A second update into a fresh staging directory must reuse verified blobs without requesting a body.
  const stage2 = path.join(tmp, 'stage2'); await mkdir(stage2, { recursive: true });
  for (const name of ['keep.md', 'change.bin', 'removed.md', 'old-name.md']) await writeFile(path.join(stage2, name), await readFile(path.join(installed, 'skills', 'demo', name)));
  const beforeReuse = calls; const second = await applyDelta({ ...base, stageDir: stage2 }); assert.equal(second.cached, 1); assert.equal(calls, beforeReuse);
  assert.equal(gitBlobHash(await readFile(path.join(stage2, 'change.bin'))), gitBlobHash(changed));
  // Corrupt bytes must fail the Git blob hash check and never touch a staged tree.
  const stage3 = path.join(tmp, 'stage3'); await mkdir(stage3, { recursive: true });
  for (const name of ['keep.md', 'change.bin', 'removed.md', 'old-name.md']) await writeFile(path.join(stage3, name), await readFile(path.join(installed, 'skills', 'demo', name)));
  await rm(path.join(cacheDir, 'blobs'), { recursive: true, force: true }); failIntegrity = true;
  await assert.rejects(applyDelta({ ...base, stageDir: stage3 }), (error) => error instanceof TransferError && error.code === 'INTEGRITY_FAILED');
  assert.equal(gitBlobHash(await readFile(path.join(stage3, 'change.bin'))), gitBlobHash(oldText));
  assert.equal(await exists(path.join(stage3, 'added.md')), false);

  // When the official probe stalls, switch remaining work to mirrors; both
  // completed files are still checked against the official Git tree's SHA.
  const smallA = Buffer.from('mirror file A\n'), smallB = Buffer.from('mirror file B\n');
  const smallManifest = { truncated: false, tree: [blob('skills/demo/a.md', smallA), blob('skills/demo/b.md', smallB)] };
  const stageMirror = path.join(tmp, 'stage-mirror'), cacheMirror = path.join(tmp, 'cache-mirror');
  await mkdir(stageMirror, { recursive: true });
  const mirrorUrls = [];
  const runAdaptive = async (args) => {
    const output = args[args.indexOf('--output') + 1], url = args.at(-1); mirrorUrls.push(url);
    if (url.startsWith('https://raw.githubusercontent.com/')) return { code: 28, stdout: '', stderr: 'simulated slow official connection' };
    const rel = decodeURIComponent(url.split('/').slice(6).join('/'));
    const data = rel.endsWith('a.md') ? smallA : smallB;
    await writeFile(output, data); return { code: 0, stdout: '', stderr: '' };
  };
  const mirrored = await applyDelta({ ...base, run: runAdaptive, cacheDir: cacheMirror, repoName: 'mirror', rev: 'c'.repeat(40), oldRev: 'd'.repeat(40), oldManifest: { truncated: false, tree: [] }, newManifest: smallManifest, stageDir: stageMirror, concurrency: 1 });
  assert.equal(mirrored.files, 2); assert.equal(mirrored.bytes, smallA.length + smallB.length);
  assert.deepEqual(await readFile(path.join(stageMirror, 'a.md')), smallA); assert.deepEqual(await readFile(path.join(stageMirror, 'b.md')), smallB);
  assert.equal(mirrorUrls.filter((url) => url.startsWith('https://raw.githubusercontent.com/')).length, 1, 'official is probed only once after detection');
  assert.equal(mirrorUrls.filter((url) => url.startsWith('https://cdn.jsdelivr.net/')).length, 2);
  assert.ok(!mirrorUrls.some((url) => url.includes('gh-proxy.com')), 'a mirror that already worked should serve later files first');
  assert.ok(!mirrorUrls.some((url) => url.includes('api.github.com')), 'healthy mirrors must not consume API quota');

  // If the early mirrors fail outright, a verified API response promotes the
  // API for subsequent small files without retrying dead mirrors first.
  const stageRoute = path.join(tmp, 'stage-route-health'), cacheRoute = path.join(tmp, 'cache-route-health');
  await mkdir(stageRoute, { recursive: true });
  const routeUrls = [];
  const runRouteHealth = async (args) => {
    const output = args[args.indexOf('--output') + 1], url = args.at(-1); routeUrls.push(url);
    if (url.startsWith('https://raw.githubusercontent.com/')) return { code: 28, stdout: '', stderr: 'simulated slow official connection' };
    if (url.startsWith('https://api.github.com/')) {
      await writeFile(output, url.includes('a.md') ? smallA : smallB); return { code: 0, stdout: '', stderr: '' };
    }
    return { code: 22, stdout: '', stderr: 'simulated mirror failure' };
  };
  const routed = await applyDelta({ ...base, run: runRouteHealth, cacheDir: cacheRoute, repoName: 'route-health', rev: '5'.repeat(40), oldRev: '6'.repeat(40), oldManifest: { truncated: false, tree: [] }, newManifest: smallManifest, stageDir: stageRoute, concurrency: 1 });
  assert.equal(routed.files, 2);
  assert.deepEqual(await readFile(path.join(stageRoute, 'a.md')), smallA); assert.deepEqual(await readFile(path.join(stageRoute, 'b.md')), smallB);
  assert.equal(routeUrls.filter((url) => url.startsWith('https://raw.githubusercontent.com/')).length, 1);
  assert.equal(routeUrls.filter((url) => url.startsWith('https://cdn.jsdelivr.net/')).length, 1, 'failed CDN should not be retried before the verified API route');
  assert.equal(routeUrls.filter((url) => url.includes('gh-proxy.com')).length, 1, 'failed proxy should not be retried before the verified API route');
  assert.equal(routeUrls.filter((url) => url.startsWith('https://api.github.com/')).length, 2);

  // Large files that need several range requests are the mirrors' weak spot.
  // The official Git Blob API must recover the whole object without Range,
  // verify its Git SHA, and only then publish it to the stage and blob cache.
  const stageBlob = path.join(tmp, 'stage-blob'), cacheBlob = path.join(tmp, 'cache-blob');
  await mkdir(stageBlob, { recursive: true });
  const blobCalls = [];
  const runBlobFallback = async (args) => {
    const output = args[args.indexOf('--output') + 1], url = args.at(-1);
    if (url.startsWith('https://api.github.com/')) {
      blobCalls.push(args);
      await writeFile(output, changed); return { code: 0, stdout: '', stderr: '' };
    }
    if (url.startsWith('https://raw.githubusercontent.com/')) return { code: 28, stdout: '', stderr: 'simulated slow official range' };
    return { code: 22, stdout: '', stderr: 'simulated mirror range failure' };
  };
  const blobManifest = { truncated: false, tree: [blob('skills/demo/big.bin', changed)] };
  const viaBlob = await applyDelta({ ...base, run: runBlobFallback, cacheDir: cacheBlob, repoName: 'blob-fallback', rev: '1'.repeat(40), oldRev: '2'.repeat(40), oldManifest: { truncated: false, tree: [] }, newManifest: blobManifest, stageDir: stageBlob, concurrency: 1 });
  assert.equal(viaBlob.files, 1); assert.equal(viaBlob.cached, 0);
  assert.deepEqual(await readFile(path.join(stageBlob, 'big.bin')), changed);
  assert.equal(gitBlobHash(await readFile(path.join(cacheBlob, 'blobs', gitBlobHash(changed)))), gitBlobHash(changed));
  assert.equal(blobCalls.length, 1, 'large-file fallback must use one whole-blob request, not one per part');
  assert.ok(blobCalls[0].at(-1).endsWith(`/git/blobs/${gitBlobHash(changed)}`), 'fallback must target the official content-addressed blob');
  assert.ok(!blobCalls[0].includes('--range'), 'whole-blob fallback must not request a range');
  assert.equal(await exists(path.join(cacheBlob, 'parts', `${gitBlobHash(changed)}.0.part`)), false);

  // A same-sized poison response through the large-file API is rejected and
  // must not leak into the stage, blob cache, or installed skill directory.
  const stagePoison = path.join(tmp, 'stage-poison-blob'), cachePoison = path.join(tmp, 'cache-poison-blob');
  await mkdir(stagePoison, { recursive: true });
  const runPoisonBlob = async (args) => {
    const output = args[args.indexOf('--output') + 1], url = args.at(-1);
    if (url.startsWith('https://api.github.com/')) { await writeFile(output, Buffer.alloc(changed.length, 7)); return { code: 0, stdout: '', stderr: '' }; }
    if (url.startsWith('https://raw.githubusercontent.com/')) return { code: 28, stdout: '', stderr: 'simulated slow official range' };
    return { code: 22, stdout: '', stderr: 'simulated mirror failure' };
  };
  await assert.rejects(applyDelta({ ...base, run: runPoisonBlob, cacheDir: cachePoison, repoName: 'blob-poison', rev: '3'.repeat(40), oldRev: '4'.repeat(40), oldManifest: { truncated: false, tree: [] }, newManifest: blobManifest, stageDir: stagePoison, concurrency: 1 }), (error) => error instanceof TransferError && error.code === 'INTEGRITY_FAILED');
  assert.equal(await exists(path.join(stagePoison, 'big.bin')), false);
  assert.equal(await exists(path.join(cachePoison, 'blobs', gitBlobHash(changed))), false);
  assert.deepEqual(await readFile(path.join(installed, 'skills', 'demo', 'change.bin')), oldText);

  // A mirror cannot inject bytes, even when its response has the correct size.
  const stageBadMirror = path.join(tmp, 'stage-bad-mirror'), cacheBadMirror = path.join(tmp, 'cache-bad-mirror');
  await mkdir(stageBadMirror, { recursive: true });
  const runBadMirror = async (args) => {
    const output = args[args.indexOf('--output') + 1], url = args.at(-1);
    if (url.startsWith('https://raw.githubusercontent.com/')) return { code: 28, stdout: '', stderr: 'simulated slow official connection' };
    await writeFile(output, Buffer.alloc(smallA.length, 0)); return { code: 0, stdout: '', stderr: '' };
  };
  await assert.rejects(applyDelta({ ...base, run: runBadMirror, cacheDir: cacheBadMirror, repoName: 'bad-mirror', rev: 'e'.repeat(40), oldRev: 'f'.repeat(40), oldManifest: { truncated: false, tree: [] }, newManifest: { truncated: false, tree: [blob('skills/demo/a.md', smallA)] }, stageDir: stageBadMirror, concurrency: 1 }), (error) => error instanceof TransferError && error.code === 'INTEGRITY_FAILED');
  assert.equal(await exists(path.join(stageBadMirror, 'a.md')), false);

  // A 403 from GitHub's unauthenticated API is a rate limit, not a reason to
  // fail the whole update. Disable that route for the rest of the job and let
  // a temporarily throttled CDN recover after a short, bounded cooldown.
  const stageThrottle = path.join(tmp, 'stage-throttle'), cacheThrottle = path.join(tmp, 'cache-throttle');
  await mkdir(stageThrottle, { recursive: true });
  let apiCalls = 0, cdnCalls = 0;
  const runThrottled = async (args) => {
    const output = args[args.indexOf('--output') + 1], url = args.at(-1);
    if (url.startsWith('https://raw.githubusercontent.com/')) return { code: 28, stdout: '', stderr: 'simulated slow official connection' };
    if (url.includes('gh-proxy.com')) return { code: 28, stdout: '', stderr: 'simulated proxy timeout' };
    if (url.startsWith('https://api.github.com/')) {
      apiCalls += 1; return { code: 22, stdout: '', stderr: 'curl: (22) The requested URL returned error: 403' };
    }
    if (url.startsWith('https://cdn.jsdelivr.net/')) {
      cdnCalls += 1;
      if (cdnCalls <= 3) return { code: 22, stdout: '', stderr: 'curl: (22) The requested URL returned error: 429' };
      const rel = decodeURIComponent(url.split('/').slice(6).join('/'));
      await writeFile(output, rel.endsWith('a.md') ? smallA : smallB);
      return { code: 0, stdout: '', stderr: '' };
    }
    return { code: 22, stdout: '', stderr: 'unexpected route' };
  };
  const throttled = await applyDelta({ ...base, run: runThrottled, cacheDir: cacheThrottle, repoName: 'throttled', rev: '7'.repeat(40), oldRev: '8'.repeat(40), oldManifest: { truncated: false, tree: [] }, newManifest: smallManifest, stageDir: stageThrottle, concurrency: 1 });
  assert.equal(throttled.files, 2);
  assert.deepEqual(await readFile(path.join(stageThrottle, 'a.md')), smallA);
  assert.deepEqual(await readFile(path.join(stageThrottle, 'b.md')), smallB);
  assert.equal(apiCalls, 1, 'a rate-limited API must be disabled after the first 403');
  assert.equal(cdnCalls, 5, 'throttled CDN responses must be retried after cooldown, then stay preferred for later files');
} finally { await rm(tmp, { recursive: true, force: true }); }
console.log('PASS transfer-delta-ranges-resume-integrity');
