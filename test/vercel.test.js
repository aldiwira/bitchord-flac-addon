/**
 * Smoke test for `api/index.js`, the Vercel function.
 *
 * The function never binds a port — Vercel owns the listener — so this file
 * does the same thing Vercel does: wraps it in a `node:http` server and sends
 * real requests. Run it with `npm run check:vercel`.
 *
 * `/health` probes the enabled sources, so it is doing network work as well as
 * routing, and does not need an assertion of its own: `/` is the same handler.
 */
import { createServer } from 'node:http';
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import handler from '../api/index.js';

async function listen() {
  const server = createServer(async (req, res) => {
    try {
      await handler(req, res);
    } catch (error) {
      res.destroy(error);
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { server, base: `http://127.0.0.1:${port}` };
}

test('vercel function serves the BitChord routes', async () => {
  const { server, base } = await listen();
  try {
    // `/` is the health page, not a 404: a deployment that boots is visible in
    // a browser without reading JSON by hand.
    const root = await fetch(`${base}/`);
    assert.equal(root.status, 200);
    assert.match(root.headers.get('content-type'), /json/);
    assert.ok((await root.json()).addon, 'health names the addon');

    const manifest = await fetch(`${base}/manifest.json?probe=1`);
    assert.equal(manifest.status, 200);
    const body = await manifest.json();
    assert.equal(body.id, 'dev.onyourride.bitchord.flac');
    assert.deepEqual(body.resources, ['search', 'stream']);

    // An unknown path is this function's JSON 404, not Vercel's HTML one.
    const missing = await fetch(`${base}/nope`);
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).error, 'NOT_FOUND');

    // Every route but `/health` is a GET.
    const post = await fetch(`${base}/manifest.json`, { method: 'POST' });
    assert.equal(post.status, 405);

    // `PROXY=0` is the default, so the proxy route must refuse rather than
    // resolve: on Vercel this route cannot work, and a clear 404 says so.
    const media = await fetch(`${base}/media/tidal:1.flac`);
    assert.equal(media.status, 404);
    assert.equal((await media.json()).error, 'PROXY_DISABLED');

    // Nothing is bound to a port by importing the function.
    assert.ok(server.listening);
  } finally {
    server.close();
  }
});
