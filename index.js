import { randomBytes, timingSafeEqual } from 'node:crypto';
import { ButlerError, createEngine } from './engine.js';
import { ENDPOINTS, REGISTRY, SIDEBAR_ID } from './registry.js';

export const name = SIDEBAR_ID;
export const inject = ['tools'];

const HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
const MAX_BODY = 64 * 1024;

export function header(headers, key) {
  if (!headers) return '';
  const wanted = key.toLowerCase();
  try { if (typeof headers.get === 'function') return String(headers.get(key) ?? headers.get(wanted) ?? ''); } catch {}
  const raw = headers[key] ?? headers[wanted];
  if (Array.isArray(raw)) return String(raw[0] ?? '');
  return typeof raw === 'string' ? raw : '';
}

export function requestHost(request) {
  const host = header(request?.headers, 'host').trim();
  if (host) return host;
  try {
    const url = new URL(String(request?.url ?? ''), 'http://127.0.0.1');
    // Resource requests rebuilt by the carrier may omit Host; only trust the
    // synthesized absolute URL when it is itself loopback.
    return url.host;
  } catch { return ''; }
}

function isLoopbackHost(host) {
  try {
    const hostname = new URL(`http://${String(host || '').trim()}`).hostname.toLowerCase();
    return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]' || hostname === '::1';
  } catch { return false; }
}

function guardLocalRequest(request) {
  if (!isLoopbackHost(requestHost(request))) return { status: 403, code: 'FORBIDDEN_HOST', error: '仅允许本机回环地址访问技能管家' };
  const site = header(request?.headers, 'sec-fetch-site').trim().toLowerCase();
  if (site === 'cross-site' || site === 'same-site') return { status: 403, code: 'CROSS_SITE', error: '已拒绝跨站请求' };
  return null;
}

export function guardRead(request) {
  if (request?.method && request.method !== 'GET') return { status: 405, code: 'METHOD_NOT_ALLOWED', error: '仅支持 GET 请求' };
  return guardLocalRequest(request);
}

export function guardPost(request, token) {
  if (request?.method !== 'POST') return { status: 405, code: 'METHOD_NOT_ALLOWED', error: '仅支持 POST 请求' };
  const base = guardLocalRequest(request);
  if (base) return base;
  const given = Buffer.from(header(request?.headers, 'x-skill-butler-token'), 'utf8');
  const expected = Buffer.from(token || '', 'utf8');
  if (!expected.length || given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return { status: 403, code: 'INVALID_TOKEN', error: '面板凭证无效，请刷新页面重试' };
  }
  const origin = header(request?.headers, 'origin').trim();
  if (origin) {
    try {
      if (new URL(origin).host !== requestHost(request)) return { status: 403, code: 'CROSS_ORIGIN', error: '已拒绝跨源写入请求' };
    } catch { return { status: 403, code: 'CROSS_ORIGIN', error: '已拒绝无效来源的写入请求' }; }
  }
  return null;
}

async function readJson(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY) throw new ButlerError('请求内容过大', 'BODY_TOO_LARGE', 413);
    chunks.push(chunk);
  }
  if (!size) return {};
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not an object');
    return value;
  } catch { throw new ButlerError('请求内容不是有效的 JSON 对象', 'INVALID_JSON', 400); }
}

function writeNodeJson(response, status, value) {
  response.writeHead(status, HEADERS);
  response.end(JSON.stringify(value));
}

function webJson(status, value) {
  return new Response(JSON.stringify(value), { status, headers: HEADERS });
}

/**
 * Bind the panel API to a DSH web carrier. Exported separately so both the
 * packaged Host and the integration test can exercise the exact same guards.
 */
export function registerButlerRoutes(webServer, { engine = createEngine(), token = randomBytes(24).toString('hex') } = {}) {
  const disposers = [];
  disposers.push(webServer.register({
    kind: 'exact', path: ENDPOINTS.state,
    resource: async (request) => {
      const denied = guardRead(request);
      if (denied) return webJson(denied.status, { ok: false, code: denied.code, error: denied.error });
      try {
        return webJson(200, { ok: true, token, state: await engine.getState() });
      } catch (error) {
        console.error(`[dsh-skill-butler] state: ${error?.message || error}`);
        return webJson(500, { ok: false, code: 'STATE_FAILED', error: '暂时无法读取技能状态，请稍后重试' });
      }
    },
  }));
  disposers.push(webServer.register({
    kind: 'exact', path: ENDPOINTS.api,
    handler: async (request, response) => {
      const denied = guardPost(request, token);
      if (denied) { writeNodeJson(response, denied.status, { ok: false, code: denied.code, error: denied.error }); return; }
      try {
        const body = await readJson(request);
        const ids = body.ids === undefined ? [] : body.ids;
        if (!Array.isArray(ids) || ids.length > 32 || ids.some((id) => typeof id !== 'string')) {
          throw new ButlerError('ids 必须是最多包含 32 个技能名称的数组', 'INVALID_IDS', 400);
        }
        let job = null;
        if (body.action === 'check') job = engine.startCheck(ids);
        else if (body.action === 'update') job = engine.startUpdate(ids);
        else if (body.action === 'cancel') {
          const cancelled = engine.cancel();
          writeNodeJson(response, 200, { ok: true, cancelRequested: cancelled });
          return;
        } else throw new ButlerError('未知操作，仅支持 check / update / cancel', 'INVALID_ACTION', 400);
        writeNodeJson(response, 202, { ok: true, job });
      } catch (error) {
        const status = error instanceof ButlerError ? error.status : 500;
        if (status >= 500) console.error(`[dsh-skill-butler] action: ${error?.message || error}`);
        writeNodeJson(response, status, {
          ok: false, code: error?.code || 'INTERNAL_ERROR',
          error: error instanceof ButlerError ? error.message : '操作未能启动，请查看运行记录或稍后重试',
        });
      }
    },
  }));
  return () => {
    for (const dispose of disposers) { try { dispose?.(); } catch {} }
  };
}

export function apply(ctx) {
  const engine = createEngine();
  const token = randomBytes(24).toString('hex');
  let attachedServer = null;
  const attach = (webCtx) => {
    let webServer = null;
    try { webServer = webCtx.get?.('webServer') ?? webCtx.webServer; } catch {}
    if (!webServer?.register) {
      console.warn('[dsh-skill-butler] webServer 服务不可用，面板 API 尚未挂载');
      return;
    }
    if (attachedServer === webServer) return;
    try {
      const dispose = registerButlerRoutes(webServer, { engine, token });
      attachedServer = webServer;
      if (typeof webCtx.effect === 'function') {
        webCtx.effect(() => () => {
          try { dispose(); } catch {}
          if (attachedServer === webServer) attachedServer = null;
        });
      }
      console.log('[dsh-skill-butler] 技能管家 API 已挂载');
    } catch (error) {
      attachedServer = null;
      console.warn(`[dsh-skill-butler] 面板路由注册失败：${error?.message || error}`);
    }
  };
  if (typeof ctx.inject === 'function') {
    try { ctx.inject(['webServer'], attach); return; } catch (error) {
      console.warn(`[dsh-skill-butler] 注入 webServer 失败：${error?.message || error}`);
    }
  }
  attach(ctx);
}

export { ButlerEngine, createEngine } from './engine.js';
export { ENDPOINTS, REGISTRY, SIDEBAR_ID };
