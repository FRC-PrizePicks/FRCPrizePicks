'use strict';
// Smoke test: in-memory fake Firebase Admin backend, exercises
// lib/state.js + lib/game.js + api handler end to end. Not part of the app.
const path = require('path');
const ROOT = __dirname;
process.env.TIME_SCALE = '600'; // compress match/selection timers so the event lifecycle finishes in seconds
process.env.STATE_WORK_TIMEOUT_MS = '5000'; // short enough for the stall test below
process.env.STATE_READ_TIMEOUT_MS = '2000';
process.env.AUTH_VERIFY_TIMEOUT_MS = '500';

// ---------- fake RTDB ----------
const store = {};
const rootUpdates = []; // payloads written through ref().update() at the RTDB root
const clone = v => v === undefined ? undefined : JSON.parse(JSON.stringify(v));
const keys = p => p.split('/').filter(Boolean);
const getAt = p => keys(p).reduce((o, k) => (o == null ? o : o[k]), store);
function setAt(p, v) {
  const ks = keys(p); let o = store;
  for (let i = 0; i < ks.length - 1; i++) { if (typeof o[ks[i]] !== 'object' || o[ks[i]] === null) o[ks[i]] = {}; o = o[ks[i]]; }
  const k = ks[ks.length - 1];
  // resolve ServerValue.increment({'.sv':{increment:n}}) against the current value
  if (v && typeof v === 'object' && v['.sv'] && typeof v['.sv'].increment === 'number') v = (+o[k] || 0) + v['.sv'].increment;
  if (v === null || v === undefined) delete o[k]; else o[k] = clone(v);
}
const makeRef = p => ({
  get: async () => ({ val: () => clone(getAt(p)), exists: () => getAt(p) !== undefined }),
  set: async v => { setAt(p, v === undefined ? null : v); for (const k in txCache) delete txCache[k]; },
  update: async obj => { if (p === '') rootUpdates.push(clone(obj)); for (const k in obj) setAt(p + '/' + k, obj[k]); for (const k in txCache) delete txCache[k]; },
  remove: async () => { setAt(p, null); for (const k in txCache) delete txCache[k]; },
  child: c => makeRef(p + '/' + c),
  transaction: async fn => {
    if (p === 'locks/gamestate') lockTx++;
    // Faithful to @firebase/database: the update fn first runs against the
    // local event cache (no listeners => only this client's own prior writes),
    // and returning undefined aborts locally WITHOUT contacting the server.
    // Only a non-undefined local result proceeds to the server re-run.
    const local = txCache[p];
    if (fn(local === undefined ? null : clone(local)) === undefined) return { committed: false };
    const cur = clone(getAt(p));
    const out = fn(cur === undefined ? null : cur);
    if (out === undefined) return { committed: false };
    setAt(p, out);
    txCache[p] = clone(out);
    return { committed: true };
  }
});
let lockTx = 0; // RTDB lock transactions (acquire/release/heartbeat)
const txCache = {}; // per-path local event cache for transaction pre-runs
const fakeRtdb = { ref: p => makeRef(p || '') };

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

// ---------- request harness ----------
async function call(method, url, body, token) {
  const req = { method, url, headers: token ? { authorization: 'Bearer ' + token } : {}, body };
  const res = { code: 0, headers: {}, body: null, writeHead(c, h) { this.code = c; this.headers = h || {}; }, end(b) { this.body = b; } };
  const u = new URL(url, 'http://x');
  let reply;
  try {
    if (u.pathname === '/api/ping') return { code: 200, json: { ok: true } };
    if (u.pathname === '/api/public') return { code: 200, json: await st.publicData() };
    reply = await st.route(req, res, u);
  } catch (e) {
    return { code: e.code || 500, json: { error: e.message } };
  }
  if (reply && reply.raw) return { code: reply.code, raw: reply.raw };
  return { code: reply ? reply.code : 500, json: reply ? reply.obj : null };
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
  // regression: releaseLock must actually delete /locks/gamestate — the SDK
  // aborts locally on undefined, so a cold cache used to orphan the lock
  ok('lock node released', getAt('locks/gamestate') === undefined, getAt('locks/gamestate'));

  // mod creates event in alice's division
  const ev = await call('POST', '/api/mod/events', { name: 'Test Event', division: su.json.division, type: 'district', startAt: Date.now() + 3600000 }, alice);
  ok('mod create event', ev.code === 200 && ev.json.id, ev);
  const eid = ev.json.id;

  // bob cannot mod
  const bobMod = await call('POST', '/api/mod/events', { name: 'X', division: 'Newton', startAt: 1 }, bob);
  ok('non-mod 403', bobMod.code === 403, bobMod);

  // moderator routes bypass the lock-free read cache, so revocation is
  // effective on the very next request (no stale wrev window)
  await call('POST', '/api/mod/grant', { username: 'bob_2' }, alice);
  const lt0 = lockTx;
  const g1 = await call('GET', '/api/mod/test-accounts', null, bob);
  ok('granted mod can list test accounts', g1.code === 200 && Array.isArray(g1.json), g1);
  ok('mod test-account list takes no lock', lockTx === lt0, lockTx - lt0);
  await call('POST', '/api/mod/grant', { username: 'bob_2', revoke: true }, alice);
  const g2 = await call('GET', '/api/mod/test-accounts', null, bob);
  ok('revoked mod gets 403', g2.code === 403, g2);

  // signups: alice + 17 test accounts = 18 entries -> 6 alliances in playoffs
  await call('POST', `/api/events/${eid}/signup`, { robotId: affordable[0].id }, alice);
  const t1 = await call('POST', '/api/mod/test-accounts/create', { count: 17, division: su.json.division }, alice);
  ok('test accounts created', t1.code === 200 && t1.json.created.length === 17 && !t1.json.failed, t1.json && t1.json.created.length);
  const tNoMod = await call('POST', '/api/mod/test-accounts/create', { count: 1 }, bob);
  ok('test account create non-mod -> 403', tNoMod.code === 403, tNoMod);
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
  ok('usernames index', store.usernames && Object.keys(store.usernames).length === 2 + 17, store.usernames && Object.keys(store.usernames).length);

  // delete a test account that is NOT in the live event (mid-event deletes are skipped)
  const t2 = await call('POST', '/api/mod/test-accounts/create', { count: 1, division: su.json.division }, alice);
  const del = await call('DELETE', '/api/mod/test-accounts', { username: t2.json.created[0].username }, alice);
  ok('del test account', del.code === 200 && del.json.deleted === 1, del.json);

  // friends
  const fr = await call('POST', '/api/friends', { username: 'bob_2' }, alice);
  ok('friend add', fr.code === 200, fr);

  // robot images: bytes live at /robotimages/{id}; the game doc keeps only a flag
  const imgB64 = Buffer.from('fake-png-bytes').toString('base64');
  const nr = await call('POST', '/api/mod/robots', { number: 7777, rank: 'F', image: 'data:image/png;base64,' + imgB64 }, alice);
  ok('mod create robot with image', nr.code === 200 && nr.json.id, nr);
  const rid = nr.json.id;
  ok('robotimages node written', !!(store.robotimages && store.robotimages[rid] && store.robotimages[rid].includes(imgB64)));
  ok('gamestate carries no image bytes', typeof store.gamestate === 'string' && !store.gamestate.includes(imgB64));
  const ri = await call('GET', `/api/robot-image/${rid}`);
  ok('robot-image endpoint serves bytes', ri.code === 200 && ri.raw && ri.raw.toString() === 'fake-png-bytes', ri.code);
  await call('PUT', `/api/mod/robots/${rid}`, { number: 7777, rank: 'F', image: '' }, alice);
  const rr = await call('GET', `/api/robots/${rid}`, null, alice);
  ok('robot image flag cleared', rr.json && rr.json.robot && rr.json.robot.image === false, rr.json && rr.json.robot && rr.json.robot.image);
  const ri2 = await call('GET', `/api/robot-image/${rid}`);
  ok('robot-image gone after clear', ri2.code !== 200, ri2.code);

  // image write is staged into the same atomic persist as the game doc
  const imgUpd = rootUpdates.find(w => w['robotimages/' + rid] !== undefined);
  ok('image staged in atomic root update', !!imgUpd && imgUpd['gamestate'] !== undefined, imgUpd && Object.keys(imgUpd));
  const imgUpd2 = rootUpdates.find(w => w['robotimages/' + rid] === null);
  ok('image removal staged as delete in root update', !!imgUpd2);

  // invalid image is rejected BEFORE the robot record is created
  const badImg = await call('POST', '/api/mod/robots', { number: 8888, rank: 'F', image: 'https://evil.example/x.png' }, alice);
  ok('invalid image rejected', badImg.code === 400, badImg);
  const stillThere = await call('GET', '/api/public');
  ok('no partial robot left behind', !stillThere.json.robots.some(r => r.number === 8888));

  // TBA team lookup: stub the outbound fetch, verify normalization + gating
  const origFetch = global.fetch;
  const tbaCalls = [];
  global.fetch = async (url, opts) => {
    tbaCalls.push({ url: String(url), opts });
    const u = String(url);
    if (u.endsWith('/team/frc3506')) return { ok: true, status: 200, json: async () => ({ team_number: 3506, nickname: 'Testbots', name: 'Testbots Team', city: 'Houston', state_prov: 'Texas', rookie_year: 2001 }) };
    if (u.endsWith('/team/frc9999')) return { ok: true, status: 200, json: async () => ({ team_number: 9999, name: 'No Nickname FC', city: 'Nowhere', state_prov: 'USA' }) };
    if (u.endsWith('/team/frc404')) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: false, status: 500, json: async () => ({}) };
  };
  process.env.TBA_API_KEY = 'smoke-tba-key';
  const lk = await call('GET', '/api/mod/robots/lookup?number=3506', null, alice);
  ok('tba lookup normalized', lk.code === 200 && lk.json.number === 3506 && lk.json.name === 'Testbots' && lk.json.location === 'Houston, Texas' && lk.json.rookie === 2001, lk.json);
  ok('tba key sent server-side only', tbaCalls.length === 1 && tbaCalls[0].opts.headers['X-TBA-Auth-Key'] === 'smoke-tba-key' && !JSON.stringify(lk.json).includes('smoke-tba-key'), tbaCalls[0]);
  ok('tba url hits team endpoint', /thebluealliance\.com\/api\/v3\/team\/frc3506$/.test(tbaCalls[0].url), tbaCalls[0].url);
  const lkNoNick = await call('GET', '/api/mod/robots/lookup?number=9999', null, alice);
  ok('tba falls back to team name', lkNoNick.code === 200 && lkNoNick.json.name === 'No Nickname FC' && lkNoNick.json.rookie === 0, lkNoNick.json);
  const lk404 = await call('GET', '/api/mod/robots/lookup?number=404', null, alice);
  ok('tba missing team -> 404', lk404.code === 404, lk404);
  const lkFail = await call('GET', '/api/mod/robots/lookup?number=12345', null, alice);
  ok('tba failure -> 503', lkFail.code === 503, lkFail);
  const lkBad = await call('GET', '/api/mod/robots/lookup?number=abc', null, alice);
  ok('tba invalid number -> 400', lkBad.code === 400, lkBad);
  const lkAnon = await call('GET', '/api/mod/robots/lookup?number=3506');
  ok('tba lookup anon -> 401', lkAnon.code === 401, lkAnon);
  const lkNonMod = await call('GET', '/api/mod/robots/lookup?number=3506', null, bob);
  ok('tba lookup non-mod -> 403', lkNonMod.code === 403, lkNonMod);
  // the lookup runs outside the game lock: a stalled TBA call must not hold up
  // other requests (e.g. a live match action arriving while it is pending)
  let releaseTba;
  const tbaGate = new Promise(r => { releaseTba = r; });
  global.fetch = () => tbaGate.then(() => ({ ok: true, status: 200, json: async () => ({ team_number: 3506, nickname: 'Late', city: 'C', state_prov: 'S', rookie_year: 2000 }) }));
  const pendingLk = call('GET', '/api/mod/robots/lookup?number=3506', null, alice);
  const duringLk = await call('GET', '/api/me', null, alice);
  ok('stalled lookup does not block other requests', duringLk.code === 200 && duringLk.json.username === 'Alice', duringLk.code);
  releaseTba();
  const doneLk = await pendingLk;
  ok('lookup completes once TBA responds', doneLk.code === 200 && doneLk.json.name === 'Late', doneLk);
  global.fetch = origFetch;
  delete process.env.TBA_API_KEY;

  // drive the event through quals -> selection -> playoffs -> complete. Every
  // poll is a separate withState/loadWorld cycle, so playoff matches finalize
  // across JSON round-trips — the po.cur/po.matches relink must preserve scores.
  let view = null, sawPlayoffs = false, done = false;
  for (let i = 0; i < 1500 && !done; i++) {
    view = await call('GET', `/api/events/${eid}`, null, alice);
    if (view.code !== 200) break;
    if (view.json.status === 'playoffs') sawPlayoffs = true;
    if (view.json.status === 'complete') done = true;
    else await new Promise(r => setTimeout(r, 120));
  }
  ok('event reached playoffs', sawPlayoffs, view && view.json.status);
  ok('event completed', done, view && view.json.status);

  const poMatches = (view && view.json.playoffs && view.json.playoffs.matches) || [];
  const fin = poMatches.find(m => !m.auto && m.red_s !== null && m.red_s !== undefined);
  ok('playoff bracket shows score', !!fin, poMatches.map(m => ({ l: m.label, rs: m.red_s, auto: m.auto })));
  if (fin) {
    const md = await call('GET', `/api/events/${eid}/match/${fin.id}`, null, alice);
    ok('match details endpoint returns result', md.code === 200 && md.json && md.json.result && md.json.result.red && typeof md.json.result.red.score === 'number', md.code);
  }

  // atomic persist: gamestate + meta/rev + changed user profiles in ONE update
  const atomic = rootUpdates.find(w => w['gamestate'] !== undefined && w['meta/rev'] !== undefined && Object.keys(w).some(k => k.startsWith('users/')));
  ok('atomic persist: gamestate+rev+users in one update', !!atomic);
  ok('meta/rev persisted', typeof (store.meta || {}).rev === 'number' && store.meta.rev > 0, store.meta);

  // lock-free reads: with nothing due, repeated GETs must not touch the RTDB lock
  ok('meta/wrev persisted', typeof store.meta.wrev === 'number' && store.meta.wrev >= store.meta.rev, store.meta);
  // urev rides in the same atomic root update as the profile writes — a
  // separate bump could fail after profiles committed and strand readers on
  // a stale /users snapshot
  const urevUpd = rootUpdates.find(w => w['meta/urev'] !== undefined);
  ok('urev bumped atomically with profile writes', !!urevUpd && urevUpd['meta/urev'] && urevUpd['meta/urev']['.sv'] && urevUpd['meta/urev']['.sv'].increment === 1, urevUpd && urevUpd['meta/urev']);
  ok('urev persisted as number', typeof (store.meta || {}).urev === 'number' && store.meta.urev > 0, store.meta && store.meta.urev);
  await call('GET', '/api/me', null, alice); // settle (may need one locked tick)
  const before = lockTx;
  let allOk = true;
  for (let i = 0; i < 20; i++) { const r = await call('GET', `/api/events/${eid}`, null, alice); const m2 = await call('GET', '/api/me', null, alice); if (r.code !== 200 || !m2.json || m2.json.username !== 'Alice') allOk = false; }
  ok('idle reads succeed', allOk);
  ok('idle reads take no lock', lockTx === before, lockTx - before);
  // a write is visible to the next read (cache republished / invalidated)
  await call('POST', '/api/mod/tokens', { username: 'Alice', amount: 123 }, alice);
  const m3 = await call('GET', '/api/me', null, alice);
  const m4 = await call('GET', '/api/me', null, alice);
  ok('write visible to lock-free read', m3.json.tokens === m4.json.tokens && m4.json.tokens >= 123, [m3.json.tokens, m4.json.tokens]);

  // stalled downstream call: the request fails retryable instead of hanging,
  // and the instance recovers once the call unsticks (no wedged chain/cache).
  // 'meta' is read on every cache revalidation, so hang it once the cache is stale.
  await new Promise(r => setTimeout(r, 400)); // let worldCache.checkedAt expire (META_TTL is 300ms)
  const origRef = fakeRtdb.ref;
  let hang = false;
  fakeRtdb.ref = p => {
    const r = origRef(p);
    return (!hang || p !== 'meta') ? r : Object.assign({}, r, { get: () => new Promise(() => {}) });
  };
  hang = true;
  const h1 = await call('GET', '/api/me', null, alice);
  ok('stalled world load fails fast', h1.code === 503, h1.code);
  hang = false;
  fakeRtdb.ref = origRef;
  const h2 = await call('GET', '/api/me', null, alice);
  ok('recovers after stall clears', h2.code === 200 && h2.json.username === 'Alice', h2.code);

  // late writes: a request that times out while its world read is stalled must
  // not persist over a newer write when that read finally resumes. /users is
  // revision-cached now, so stall /meta — loadWorld reads it on every request.
  const realRef = fakeRtdb.ref;
  let armed = true, release;
  const gate = new Promise(r => { release = r; });
  fakeRtdb.ref = p => {
    const r = realRef(p);
    if (!armed || p !== 'meta') return r;
    armed = false; // stall only the first request's meta read
    return Object.assign({}, r, { get: () => gate.then(() => r.get()) });
  };
  const startAt = Date.now() + 7200000;
  const late1 = await call('POST', '/api/mod/events', { name: 'Late A', division: su.json.division, type: 'district', startAt }, alice);
  ok('stalled write fails retryable', late1.code === 503, late1.code);
  const late2 = await call('POST', '/api/mod/events', { name: 'Late B', division: su.json.division, type: 'district', startAt }, alice);
  ok('next write succeeds', late2.code === 200, late2);
  release(); // the timed-out request resumes now
  await new Promise(r => setTimeout(r, 300));
  fakeRtdb.ref = realRef;
  const evNames = Object.values(JSON.parse(store.gamestate).events).map(e => e.name);
  ok('late request did not overwrite newer write', evNames.includes('Late B') && !evNames.includes('Late A'), evNames.filter(n => /^Late/.test(n)));
  const afterLate = await call('GET', '/api/me', null, alice);
  ok('instance healthy after late resume', afterLate.code === 200 && afterLate.json.username === 'Alice', afterLate.code);

  // late world install: a request that times out on a LATE read of loadWorld
  // (the post-load meta recheck) must not install its stale world over a newer
  // committed write when it resumes. loadWorld reads /meta twice (before and
  // after the parallel load), so the second meta read of the request is the
  // final one — hanging it once exercises the fence.
  const realRef4 = fakeRtdb.ref;
  let metaN = 0, gateFinal = false, release4;
  const gate4 = new Promise(r => { release4 = r; });
  fakeRtdb.ref = p => {
    const r = realRef4(p);
    if (p !== 'meta') return r;
    return Object.assign({}, r, { get: () => { metaN++; return (gateFinal && metaN === 2) ? gate4.then(() => r.get()) : r.get(); } });
  };
  gateFinal = true; metaN = 0;
  const lf1 = await call('POST', '/api/mod/events', { name: 'LF A', division: su.json.division, type: 'district', startAt: Date.now() + 7200000 }, alice);
  ok('stalled final meta read fails retryable', lf1.code === 503, lf1.code);
  gateFinal = false;
  const lf2 = await call('POST', '/api/mod/events', { name: 'LF B', division: su.json.division, type: 'district', startAt: Date.now() + 7200000 }, alice);
  ok('write during stalled final read succeeds', lf2.code === 200, lf2.code);
  release4(); // the timed-out request resumes now
  await new Promise(r => setTimeout(r, 300));
  fakeRtdb.ref = realRef4;
  const lfNames = Object.values((game.getDb().events) || {}).map(e => e.name);
  ok('late load did not install stale world', lfNames.includes('LF B') && !lfNames.includes('LF A'), lfNames.filter(n => /^LF/.test(n)));

  // token verification stall: a valid session must fail retryable (503), not
  // silently degrade to anonymous (200 null on /api/me, 401 on protected routes)
  const origVerify = fakeAuth.verifyIdToken;
  fakeAuth.verifyIdToken = () => new Promise(() => {});
  const vm = await call('GET', '/api/me', null, alice);
  ok('me verification stall -> 503 not null', vm.code === 503, vm.code);
  const ve = await call('GET', '/api/events', null, alice);
  ok('protected route verification stall -> 503 not 401', ve.code === 503, ve.code);
  const vp = await call('POST', '/api/me/email', { email: 'a@b.c' }, alice);
  ok('locked-path verification stall -> 503', vp.code === 503, vp.code);
  fakeAuth.verifyIdToken = origVerify;
  const vm2 = await call('GET', '/api/me', null, alice);
  ok('auth recovers after verify stall', vm2.code === 200 && vm2.json.username === 'Alice', vm2.code);

  // late signup: stall the username-index write (not the world read). The
  // request times out mid-provision; when it resumes it must roll back fully —
  // no profile, no index entry, no auth user — instead of committing into the
  // world a later request loaded.
  const realRef3 = fakeRtdb.ref;
  let hangCarol = true, release3;
  const gate3 = new Promise(r => { release3 = r; });
  fakeRtdb.ref = p => {
    const r = realRef3(p);
    if (p !== 'usernames') return r; // child() bypasses fakeRtdb.ref, so wrap the parent
    return Object.assign({}, r, {
      child: c => {
        const cr = r.child(c);
        if (c !== 'carol') return cr;
        return Object.assign({}, cr, { set: v => (hangCarol ? gate3.then(() => cr.set(v)) : cr.set(v)) });
      }
    });
  };
  const suLate = await call('POST', '/api/signup', { username: 'carol', password: 'secret1', cart: [affordable[0].id] });
  ok('stalled signup fails retryable', suLate.code === 503, suLate.code);
  const suDave = await call('POST', '/api/signup', { username: 'dave', password: 'secret1', cart: [affordable[0].id] });
  ok('next signup succeeds while first is stalled', suDave.code === 200, suDave.code);
  hangCarol = false;
  release3(); // the timed-out signup resumes now and must roll back
  await new Promise(r => setTimeout(r, 300));
  fakeRtdb.ref = realRef3;
  const carolUsers = Object.values(store.users || {}).filter(u => u.username === 'carol');
  ok('dead signup left no profile', carolUsers.length === 0, carolUsers.length);
  ok('dead signup left no index entry', !(store.usernames && store.usernames.carol), store.usernames && store.usernames.carol);
  ok('dead signup left no auth user', !byEmail['carol@fpp.invalid'], byEmail['carol@fpp.invalid']);
  ok('other signup unaffected', !!(store.usernames && store.usernames.dave));
  const suRetry = await call('POST', '/api/signup', { username: 'carol', password: 'secret1', cart: [affordable[0].id] });
  ok('username reusable after rollback', suRetry.code === 200 && suRetry.json.username === 'carol' && suRetry.json.isMod === false, suRetry.code);

  // moderator revocation must be re-checked inside the lock: the unlocked plan
  // phase can be followed by a revoke before purgeTestUsers runs
  const purgeCode = uid => { try { return game.withDb(game.getDb(), () => { game.purgeTestUsers({ deletedUsers: [] }, [], uid); return 0; }); } catch (e) { return e.code || 500; } };
  ok('purge re-checks mod inside lock (non-mod)', purgeCode(bob) === 403, purgeCode(bob));
  ok('purge allows current mod', purgeCode(alice) === 0, purgeCode(alice));

  // a huge numeric testNNN username must not send the name allocator into an
  // infinite loop (16+ digits overflow float precision; ++seq stops changing)
  store.usernames['test9999999999999999'] = 'ghost1';
  store.usernames['test10000000000000000'] = 'ghost2';
  const tBig = await call('POST', '/api/mod/test-accounts/create', { count: 2 }, alice);
  ok('huge testNNN names dont wedge allocator', tBig.code === 200 && tBig.json.created.length === 2, tBig.code);
  delete store.usernames['test9999999999999999'];
  delete store.usernames['test10000000000000000'];

  // team number 0 is a valid robot — the unlocked list must not drop it via a
  // truthiness filter (the mod form accepts "0" and mkRobot stores it as 0)
  const rb0 = await call('POST', '/api/mod/robots', { number: '0', rank: 'F' }, alice);
  const t0 = await call('POST', '/api/mod/test-accounts/create', { count: 1, robotId: rb0.json.id }, alice);
  const list0 = await call('GET', '/api/mod/test-accounts', null, alice);
  const acc0 = (list0.json || []).find(x => x.username === t0.json.created[0].username);
  ok('test-account list keeps team 0', !!acc0 && acc0.robots.includes(0), acc0);

  // a failed purchase write must not contaminate the revision-gated /users
  // cache: normUser used to share the cached profile's arrays, so the added
  // robot survived in cache while the token debit (a scalar) did not
  await call('POST', '/api/mod/tokens', { username: 'Alice', amount: 9000 }, alice);
  const meNow = await call('GET', '/api/me', null, alice);
  const ownedIds = new Set((meNow.json.inventory || []).map(r => r.id));
  const shopRb = pub.json.robots.find(r => !ownedIds.has(r.id) && priceOf(r) <= meNow.json.tokens);
  const realRef5 = fakeRtdb.ref;
  let failUpdate = true;
  fakeRtdb.ref = p => {
    const r = realRef5(p);
    if ((p || '') !== '') return r; // only the root-level persist update
    return Object.assign({}, r, { update: async obj => { if (failUpdate) { failUpdate = false; throw new Error('rtdb down'); } return r.update(obj); } });
  };
  const tokBefore = meNow.json.tokens;
  const buyFail = await call('POST', '/api/shop/buy', { robotId: shopRb.id }, alice);
  ok('purchase write failure surfaces', buyFail.code >= 500, buyFail.code);
  fakeRtdb.ref = realRef5;
  // a DIFFERENT email forces a real profile write — same-value saves diff to
  // nothing and would leave the contaminated cache untested
  await call('POST', '/api/me/email', { email: 'alice@example.com' }, alice);
  const profNow = (store.users || {})[alice] || {};
  ok('unpaid robot not persisted by later profile write', !(profNow.inventory || []).includes(shopRb.id), profNow.inventory);
  ok('profile write kept correct token balance', profNow.tokens === tokBefore, [profNow.tokens, tokBefore]);
  const buyRetry = await call('POST', '/api/shop/buy', { robotId: shopRb.id }, alice);
  ok('purchase retry succeeds after failed write', buyRetry.code === 200 && buyRetry.json.tokens === tokBefore - priceOf(shopRb), [buyRetry.code, buyRetry.json && buyRetry.json.tokens, tokBefore - priceOf(shopRb)]);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('HARNESS ERROR', e); process.exit(1); });
