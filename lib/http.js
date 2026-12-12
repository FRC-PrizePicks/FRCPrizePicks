'use strict';
// HTTP helpers for the Vercel function. Handlers never write to res directly:
// send()/sendRaw() return a reply descriptor that travels back through
// withState()'s return value, so concurrent requests sharing one function
// instance can never leak a reply into each other.
class HttpErr extends Error { constructor(c, m) { super(m); this.code = c; } }
const need = (c, m) => { if (!c) throw new HttpErr(400, m); };

exports.send = (res, code, obj, hdr) => ({ code, obj, hdr });
exports.sendRaw = (res, code, buf, type) => ({ code, raw: buf, type });

exports.json = (res, code, obj) => {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
};

// Bounds an await so a stalled downstream call (RTDB, Firebase Auth) can't hang
// a request — or an instance's serialized chain — until the platform kills it.
// The timer is cleared on settle so it never keeps the invocation alive.
exports.withTimeout = (p, ms) => new Promise((ok, no) => {
  // no unref(): if the wrapped call wedged with no handles left, this timer
  // must still be able to fire — it IS the recovery mechanism
  const t = setTimeout(() => no(new HttpErr(503, 'Server busy, try again')), ms);
  p.then(v => { clearTimeout(t); ok(v); }, e => { clearTimeout(t); no(e); });
});
exports.fail = (res, e) => {
  const code = e instanceof HttpErr ? e.code : 500;
  if (code === 500) console.error(e);
  exports.json(res, code, { error: code === 500 ? 'Server error' : (e && e.message) || 'Error' });
};
exports.HttpErr = HttpErr;
exports.need = need;
