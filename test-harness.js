'use strict';
// Shared harness for test-live.js and test-scale.js: an in-memory fake
// Firebase Admin (RTDB + Auth), the request helper, and a live-event setup.
// Never touches a real database. Not part of the app.
const path = require('path');
const ROOT = __dirname;
delete process.env.TIME_SCALE; // real-time match clock; tests place phases by rewriting t0
process.env.STATE_WORK_TIMEOUT_MS = process.env.STATE_WORK_TIMEOUT_MS || '5000';
process.env.STATE_READ_TIMEOUT_MS = process.env.STATE_READ_TIMEOUT_MS || '2000';
process.env.AUTH_VERIFY_TIMEOUT_MS = '500';

const store = {};
const stats = { lockTx: 0, gets: {}, rootUpdates: [], trace: [] };
const clone = v => v === undefined ? undefined : JSON.parse(JSON.stringify(v));
const keys = p => p.split('/').filter(Boolean);
const getAt = p => keys(p).reduce((o, k) => (o == null ? o : o[k]), store);
function setAt(p, v) {
  const ks = keys(p); let o = store;
  for (let i = 0; i < ks.length - 1; i++) { if (typeof o[ks[i]] !== 'object' || o[ks[i]] === null) o[ks[i]] = {}; o = o[ks[i]]; }
  const k = ks[ks.length - 1];
  if (v && typeof v === 'object' && v['.sv'] && typeof v['.sv'].increment === 'number') v = (+o[k] || 0) + v['.sv'].increment;
  if (v === null || v === undefined) delete o[k]; else o[k] = clone(v);
}
const makeRef = p => ({
  get: async () => { stats.gets[p] = (stats.gets[p] || 0) + 1; return { val: () => clone(getAt(p)), exists: () => getAt(p) !== undefined }; },
  set: async v => setAt(p, v === undefined ? null : v),
  update: async obj => {
    if (p === '') {
      if (stats.failRootUpdates > 0) { stats.failRootUpdates--; throw new Error('injected root update failure'); }
      stats.rootUpdates.push(clone(obj));
      stats.trace.push('update');
      const ks = Object.keys(obj); // real RTDB rejects overlapping paths in one multi-location update
      for (const a of ks) for (const b of ks) if (a !== b && b.startsWith(a + '/')) throw new Error('overlapping update paths: ' + a + ' / ' + b);
    }
    for (const k in obj) setAt(p + '/' + k, obj[k]);
  },
  remove: async () => setAt(p, null),
  child: c => makeRef(p + '/' + c),
  transaction: async fn => {
    if (p === 'locks/gamestate') stats.lockTx++;
    if (p.startsWith('live/')) stats.trace.push('tx:' + p);
    if (stats.txGate && stats.txGate[p]) await stats.txGate[p]; // a test can stall one node's transaction
    const out = fn(getAt(p) === undefined ? null : clone(getAt(p)));
    if (out === undefined) return { committed: false };
    setAt(p, out); return { committed: true };
  }
});
const fakeRtdb = { ref: p => makeRef(p || '') };
let seq = 0; const authUsers = {}; const byEmail = {};
const fakeAuth = {
  verifyIdToken: async t => { if (!authUsers[t]) throw new Error('bad token'); return { uid: t }; },
  createUser: async o => { const uid = 'uid' + (++seq); authUsers[uid] = o; byEmail[o.email] = uid; return { uid }; },
  getUserByEmail: async e => { const uid = byEmail[e]; if (!uid) { const err = new Error('nf'); err.code = 'auth/user-not-found'; throw err; } return { uid }; },
  deleteUser: async uid => { delete authUsers[uid]; }
};
const fbPath = path.join(ROOT, 'lib', 'firebase.js');
require.cache[fbPath] = { id: fbPath, filename: fbPath, loaded: true, exports: { auth: () => fakeAuth, db: () => fakeRtdb } };
const st = require(path.join(ROOT, 'lib', 'state.js'));
const game = require(path.join(ROOT, 'lib', 'game.js'));

async function call(method, url, body, token, arrivedAt) {
  const req = { method, url, headers: token ? { authorization: 'Bearer ' + token } : {}, body };
  if (arrivedAt) req.arrivedAt = arrivedAt;
  const u = new URL(url, 'http://x');
  try {
    if (u.pathname === '/api/public') return { code: 200, json: await st.publicData() };
    const r = await st.route(req, {}, u);
    return { code: r ? r.code : 500, json: r ? r.obj : null };
  } catch (e) { return { code: e.code || 500, json: { error: e.message } }; }
}
let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) { pass++; console.log('  ok', name); } else { fail++; console.log('  FAIL', name, extra === undefined ? '' : JSON.stringify(extra)); } };
const done = () => { console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const D = { q: 60000, a: 20000, t: 90000, e: 30000, g: 12000 };
// the stored game doc (hot part) as an object
const doc = () => JSON.parse(store.gamestate);
// Places the current qual match so that "now" is `offset` ms into it, as if
// time had passed, then waits out the read cache's revalidation (300ms).
async function setMatchClock(eid, offset) {
  const d = doc(), ev = d.events[eid], m = ev.quals[ev.cur];
  m.t0 = Date.now() - offset;
  store.gamestate = JSON.stringify(d);
  store.meta.rev++; store.meta.wrev++;
  await sleep(350);
  return m;
}
// Mod "Alice" (robot 2910, an L3 climber) + 5 test accounts in one district
// event, started, first qual match in its queue phase.
async function setupEvent() {
  const pub = await call('GET', '/api/public');
  const climber = pub.json.robots.find(r => r.number === 2910);
  const su = await call('POST', '/api/signup', { username: 'Alice', password: 'secret1', cart: [climber.id] });
  const alice = su.json.id, div = su.json.division;
  const ev = await call('POST', '/api/mod/events', { name: 'Live Test', division: div, type: 'district', startAt: Date.now() + 3600000 }, alice);
  const eid = ev.json.id;
  await call('POST', `/api/events/${eid}/signup`, { robotId: climber.id }, alice);
  const t = await call('POST', '/api/mod/test-accounts/create', { count: 5, division: div }, alice);
  const others = [];
  for (const acc of t.json.created) {
    const us = await call('GET', '/api/users?q=' + acc.username, null, alice);
    const uid = us.json.find(x => x.username === acc.username).id;
    others.push(uid);
    const me = await call('GET', '/api/me', null, uid);
    await call('POST', `/api/events/${eid}/signup`, { robotId: me.json.inventory[0].id }, uid);
  }
  await call('POST', `/api/mod/events/${eid}/start`, {}, alice);
  const v0 = await call('GET', `/api/events/${eid}`, null, alice);
  await sleep(350);
  return { pub, su, alice, others, eid, climber, v0, mid: v0.json.current && v0.json.current.id };
}

module.exports = { store, stats, st, game, call, ok, done, sleep, D, doc, setMatchClock, setupEvent };
