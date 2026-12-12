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
exports.fail = (res, e) => {
  const code = e instanceof HttpErr ? e.code : 500;
  if (code === 500) console.error(e);
  exports.json(res, code, { error: code === 500 ? 'Server error' : (e && e.message) || 'Error' });
};
exports.HttpErr = HttpErr;
exports.need = need;
