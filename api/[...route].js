'use strict';
// Vercel catch-all for /api/*. All stateful routes run inside lib/state.js's
// locked load->tick->handle->persist cycle; Discord notifications are awaited
// before the response is written so serverless instances can't freeze early.
const game = require('../../lib/game');
const st = require('../../lib/state');
const http = require('../../lib/http');
const { flushNotifies } = require('../../lib/discord');

module.exports = async (req, res) => {
  http.begin();
  const url = new URL(req.url || '/', 'http://localhost');
  const p = url.pathname;
  try {
    if (p === '/api/ping') return http.json(res, 200, { ok: true, t: Date.now() });
    if (req.method === 'GET' && p === '/api/public') return http.json(res, 200, await st.publicData());
    const im = req.method === 'GET' && p.match(/^\/api\/robot-image\/(\d+)$/);
    if (im) {
      const img = await st.robotImage(im[1]);
      if (!img) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': img.type, 'Cache-Control': 'max-age=60', 'X-Content-Type-Options': 'nosniff' });
      return res.end(img.raw);
    }
    try {
      await st.withState(ctx => game.handleApi(req, res, url, ctx));
    } finally {
      await flushNotifies().catch(() => {});
    }
    const r = http.takeReply();
    if (r && r.raw) {
      res.writeHead(r.code, { 'Content-Type': r.type, 'X-Content-Type-Options': 'nosniff' });
      return res.end(r.raw);
    }
    if (r) {
      res.writeHead(r.code, Object.assign({ 'Content-Type': 'application/json' }, r.hdr || {}));
      return res.end(JSON.stringify(r.obj));
    }
    return http.json(res, 500, { error: 'Server error' });
  } catch (e) {
    await flushNotifies().catch(() => {});
    return http.fail(res, e);
  }
};
