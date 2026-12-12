'use strict';
// HTTP helpers for the Vercel function. Handlers never write to res directly:
// send()/sendRaw() capture the reply and the dispatcher writes it after
// Discord notifications have been flushed.
class HttpErr extends Error { constructor(c, m) { super(m); this.code = c; } }
const need = (c, m) => { if (!c) throw new HttpErr(400, m); };

let reply = null;
exports.begin = () => { reply = null; };
exports.send = (res, code, obj, hdr) => { reply = { code, obj, hdr }; return reply; };
exports.sendRaw = (res, code, buf, type) => { reply = { code, raw: buf, type }; return reply; };
exports.takeReply = () => reply;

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
