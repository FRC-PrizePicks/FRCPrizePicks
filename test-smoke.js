'use strict';
// Smoke test: in-memory fake Firebase Admin backend, exercises
// lib/state.js + lib/game.js + api handler end to end. Not part of the app.
const path = require('path');
const ROOT = __dirname;

// ---------- fake RTDB ----------
const store = {};
const clone = v => v === undefined ? undefined : JSON.parse(JSON.stringify(v));
const keys = p => p.split('/').filter(Boolean);
const getAt = p => keys(p).reduce((o, k) => (o == null ? o : o[k]), store);
function setAt(p, v) {
  const ks = keys(p); let o = store;
  for (let i = 0; i < ks.length - 1; i++) { if (typeof o[ks[i]] !== 'object' || o[ks[i]] === null) o[ks[i]] = {}; o = o[ks[i]]; }
  if (v === null || v === undefined) delete o[ks[ks.length - 1]]; else o[ks[ks.length - 1]] = clone(v);
}
const makeRef = p => ({
  get: async () => ({ val: () => clone(getAt(p)), exists: () => getAt(p) !== undefined }),
  set: async v => setAt(p, v === undefined ? null : v),
  update: async obj => { for (const k in obj) setAt(p + '/' + k, obj[k]); },
  remove: async () => setAt(p, null),
  child: c => makeRef(p + '/' + c),
  transaction: async fn => {
    const cur = clone(getAt(p));
    const out = fn(cur === undefined ? null : cur);
    if (out === undefined) return { committed: false };
    setAt(p, out);
    return { committed: true };
  }
});
const fakeRtdb = { ref: p => makeRef(p) };

// ---------- fake Auth ----------
let seq = 0; const authUsers = {}; const byEmail = {};
const fakeAuth = {
  verifyIdToken: async t => { if (!authUsers[t]) throw new Error('bad token'); return { uid: t }; },
  createUser: async o => { const uid = 'uid' + (++seq); authUsers[uid] = o; byEmail[o.email] = uid; return { uid }; },
  getUserByEmail: async e => { const uid = byEmail[e]; if (!uid) { const err = new Error('nf'); err.code = 'auth/user-not-found'; throw err; } return { uid }; },
  deleteUser: async uid => { delete authUsers[uid]; for (const e in byEmail) if (byEmail[e] === uid) delete byEmail[e]; }
};

// inject fake firebase before lib modules load it
const fbPath = path.join(ROOT, 'lib', 'firebase.js');
require.cache[fbPath] = { id: fbPath, filename: fbPath, loaded: true, exports: { auth: () => fakeAuth, db: () => fakeRtdb } };

const st = require(path.join(ROOT, 'lib', 'state.js'));
const game = require(path.join(ROOT, 'lib', 'game.js'));
const http = require(path.join(ROOT, 'lib', 'http.js'));

// ---------- request harness ----------
async function call(method, url, body, token) {
  const req = { method, url, headers: token ? { authorization: 'Bearer ' + token } : {}, body };
  const res = { code: 0, headers: {}, body: null, writeHead(c, h) { this.code = c; this.headers = h || {}; }, end(b) { this.body = b; } };
  const u = new URL(url, 'http://x');
  http.begin();
  let reply;
  try {
    if (u.pathname === '/api/ping') return { code: 200, json: { ok: true } };
    if (u.pathname === '/api/public') return { code: 200, json: await st.publicData() };
    reply = await st.withState(ctx => game.handleApi(req, res, u, ctx));
  } catch (e) {
    return { code: e.code || 500, json: { error: e.message } };
  }
  const r = http.takeReply();
  if (r && r.raw) return { code: r.code, raw: r.raw };
  return { code: r ? r.code : 500, json: r ? r.obj : null };
}
const j = r => r.json;
let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) { pass++; console.log('  ok', name); } else { fail++; console.log('  FAIL', name, extra === undefined ? '' : JSON.stringify(extra)); } };

(async () => {
  // public data + seeding
  const pub = await call('GET', '/api/public');
  ok('public robots seeded', pub.json && pub.json.robots.length === 12, pub.json && pub.json.robots.length);

  // signup (pick an affordable robot: starting tokens are 6000)
  const priceOf = r => pub.json.ranks.find(x => x.rank === r.rank).price;
  const affordable = pub.json.robots.filter(r => priceOf(r) <= 6000);
  const su = await call('POST', '/api/signup', { username: 'Alice', password: 'secret1', email: 'a@b.c', cart: [affordable[0].id] });
  ok('signup 200', su.code === 200, su);
  ok('signup returns me', su.json && su.json.username === 'Alice' && su.json.isMod === true, su.json && su.json.username);
  const alice = su.json.id;
  ok('first user is mod', su.json.isMod === true);

  // duplicate username (case-insensitive)
  const dup = await call('POST', '/api/signup', { username: 'alice', password: 'secret1', cart: [affordable[0].id] });
  ok('dup username rejected', dup.code === 409 || dup.code === 400, dup);

  // bad username
  const bad = await call('POST', '/api/signup', { username: 'a!', password: 'secret1', cart: [affordable[0].id] });
  ok('bad username rejected', bad.code === 400, bad);

  // me with/without token
  const me = await call('GET', '/api/me', null, alice);
  ok('/api/me authed', me.json && me.json.username === 'Alice', me.json);
  const meAnon = await call('GET', '/api/me');
  ok('/api/me anon null', meAnon.json === null, meAnon);
  const evAnon = await call('GET', '/api/events');
  ok('/api/events anon 401', evAnon.code === 401, evAnon);

  // second user (not mod)
  const su2 = await call('POST', '/api/signup', { username: 'bob_2', password: 'secret1', cart: [affordable[1].id] });
  ok('second signup', su2.code === 200 && su2.json.isMod === false, su2.json && su2.json.isMod);
  const bob = su2.json.id;

  // presence written
  ok('presence node', !!store.presence && !!store.presence[alice], store.presence && Object.keys(store.presence));

  // shop buy (grant tokens first — alice only has 500 left)
  await call('POST', '/api/mod/tokens', { username: 'Alice', amount: 9000 }, alice);
  const buyRb = affordable.find(r => r.id !== affordable[0].id);
  const buy = await call('POST', '/api/shop/buy', { robotId: buyRb.id }, alice);
  ok('shop buy', buy.code === 200 && buy.json.tokens === su.json.tokens + 9000 - priceOf(buyRb), buy.json && buy.json.tokens);

  // mod creates event in alice's division
  const ev = await call('POST', '/api/mod/events', { name: 'Test Event', division: su.json.division, type: 'district', startAt: Date.now() + 3600000 }, alice);
  ok('mod create event', ev.code === 200 && ev.json.id, ev);
  const eid = ev.json.id;

  // bob cannot mod
  const bobMod = await call('POST', '/api/mod/events', { name: 'X', division: 'Newton', startAt: 1 }, bob);
  ok('non-mod 403', bobMod.code === 403, bobMod);

  // signups: alice + 5 test accounts to reach 6
  await call('POST', `/api/events/${eid}/signup`, { robotId: affordable[0].id }, alice);
  const t1 = await call('POST', '/api/mod/test-accounts', { count: 5, division: su.json.division }, alice);
  ok('test accounts created', t1.code === 200 && t1.json.created.length === 5, t1.json && t1.json.created.length);
  // sign them up with a robot they actually own
  for (const acc of t1.json.created) {
    const us = await call('GET', '/api/users?q=' + acc.username, null, alice);
    const u = us.json.find(x => x.username === acc.username);
    const meT = await call('GET', '/api/me', null, u.id);
    await call('POST', `/api/events/${eid}/signup`, { robotId: meT.json.inventory[0].id }, u.id);
  }

  // start the event, then the next request ticks it into quals
  await call('POST', `/api/mod/events/${eid}/start`, {}, alice);
  const evView = await call('GET', `/api/events/${eid}`, null, alice);
  ok('event ticked to quals', ['quals', 'wait', 'selection', 'playoffs', 'complete'].includes(evView.json.status), evView.json && evView.json.status);

  // persistence across "restart": state still there on next call
  const evView2 = await call('GET', `/api/events/${eid}`, null, alice);
  ok('state persists', evView2.code === 200 && evView2.json.name === 'Test Event');

  // gamestate stored as string
  ok('gamestate is string', typeof store.gamestate === 'string' && store.gamestate.length > 100);
  ok('users node exists', !!store.users && !!store.users[alice] && store.users[alice].username === 'Alice');
  ok('usernames index', store.usernames && Object.keys(store.usernames).length === 2 + 5, store.usernames && Object.keys(store.usernames).length);

  // delete a test account that is NOT in the live event (mid-event deletes are skipped)
  const t2 = await call('POST', '/api/mod/test-accounts', { count: 1, division: su.json.division }, alice);
  const del = await call('DELETE', '/api/mod/test-accounts', { username: t2.json.created[0].username }, alice);
  ok('del test account', del.code === 200 && del.json.deleted === 1, del.json);

  // friends
  const fr = await call('POST', '/api/friends', { username: 'bob_2' }, alice);
  ok('friend add', fr.code === 200, fr);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('HARNESS ERROR', e); process.exit(1); });
