/**
 * Vercel entry point — everything `server.js` routes, as one Node function.
 *
 * Vercel serves any request that matches no file under `/api` onto `/api`, so
 * this one function answers `/manifest.json`, `/search`, `/stream/{id}`,
 * `/media/{id}.flac` and `/health` at the root of the deployment, which is the
 * URL BitChord is given. This is why there is also a `vercel.json`: without one,
 * Vercel's build step treats this file as a single-function handler rather than
 * the project's Node server, and `src/` and `vendor/` would not be beside it.
 *
 * Unlike `server.js`, nothing is bound to a port: Vercel owns the listener and
 * hands each request over as `(req, res)` on `node:http`.
 *
 *   Environment:
 *     SOURCES          comma-separated source list
 *     PROXY            '1' to serve audio through here
 *     ADDON_TOKEN      if set, required as ?token= on every route
 *     BITCHORD_AUTH    off | log | enforce (see src/lib/auth.js)
 *     BITCHORD_HOSTS   the public hostname BitChord is given, when enforcing
 */

import { randomUUID } from 'node:crypto';
import { TOKEN, AUTH_MODE, AUTH_HOSTS } from '../src/config.js';
import { MANIFEST } from '../src/manifest.js';
import { createAuth, parseHosts } from '../src/lib/auth.js';
import { tokenOk, json, log } from '../src/utils/response.js';
import { handleSearch } from '../src/handlers/search.js';
import { handleStream } from '../src/handlers/stream.js';
import { handleMedia } from '../src/handlers/media.js';
import { handleHealth } from '../src/handlers/health.js';

// Module scope runs once per warm instance, not once per request.
const auth = createAuth({ mode: AUTH_MODE, hosts: parseHosts(AUTH_HOSTS) });

/** See server.js: false means the request was refused and answered. */
async function allowed(req, res, path) {
  if (auth.mode === 'off') return true;
  const outcome = await auth.check(req);
  if (outcome.ok) return true;
  if (auth.mode === 'log') {
    log('warn', 'bitchord auth would refuse', { path, code: outcome.error ?? 'unknown' });
    return true;
  }
  res.writeHead(outcome.status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(outcome.body),
    'Cache-Control': 'no-store',
    ...outcome.headers,
  });
  res.end(outcome.body);
  log('info', 'bitchord auth refused', { path, code: outcome.error });
  return false;
}

export default async function handler(req, res) {
  const requestId = randomUUID().slice(0, 8);
  const url = new URL(req.url, `http://${req.headers.host ?? 'localhost'}`);
  const started = Date.now();
  res.setHeader('X-Request-Id', requestId);
  try {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Range',
        'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
      });
      return res.end();
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return json(res, 405, { error: 'METHOD_NOT_ALLOWED', message: 'every route is a GET' });
    }
    if (!tokenOk(url.searchParams.get('token'), TOKEN) && url.pathname !== '/health') {
      return json(res, 401, { error: 'UNAUTHORIZED', message: 'a ?token= is required' });
    }
    const path = url.pathname.replace(/\/+$/, '') || '/';
    if (path === '/manifest.json' || path === '/manifest') {
      return json(res, 200, MANIFEST);
    }
    if (path === '/search') {
      if (!(await allowed(req, res, path))) return;
      return await handleSearch(req, res, url);
    }
    if (path.startsWith('/stream/') || path.startsWith('/media/')) {
      if (!(await allowed(req, res, path))) return;
      return path.startsWith('/stream/')
        ? await handleStream(req, res, url)
        : await handleMedia(req, res, url);
    }
    if (path === '/' || path === '/health') return await handleHealth(req, res);
    return json(res, 404, {
      error: 'NOT_FOUND',
      message: 'see GET /health for the routes this addon serves',
    });
  } catch (error) {
    log('error', 'unhandled', { requestId, path: url.pathname, error: error.stack ?? error.message });
    if (!res.headersSent) {
      return json(res, 500, { error: 'INTERNAL', message: error.message, requestId });
    }
    res.destroy();
  } finally {
    if (res.headersSent) {
      log('info', 'request', {
        requestId,
        method: req.method,
        path: url.pathname,
        status: res.statusCode,
        ms: Date.now() - started,
        ip: (req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() || req.socket?.remoteAddress,
      });
    }
  }
}
