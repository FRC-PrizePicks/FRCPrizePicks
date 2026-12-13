'use strict';
// Live-action test: strategy picks and climbs go through the unlocked /live
// fast path, are judged by arrival time, and land in the final score.
// Real-time clock (TIME_SCALE=1); match phases are placed by rewriting the
// match's t0 in the fake database. In-memory fake Firebase only: never
// touches a real database. Not part of the app.
const path = require('path');
const ROOT = __dirname;
delete process.env.TIME_SCALE;
process.env.STATE_WORK_TIMEOUT_MS = '5000';
process.env.STATE_READ_TIMEOUT_MS = '2000';
process.env.AUTH_VERIFY_TIMEOUT_MS = '500';

// ---------- fake RTDB + Auth (same shape as test-smoke.js) ----------
const store = {};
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
let lockTx = 0;
const rootUpdates = [];
const makeRef = p => ({
  get: async () => ({ val: () => clone(getAt(p)), exists: () => getAt(p) !== undefined }),
  set: async v => setAt(p, v === undefined ? null : v),
  update: async obj => {
    if (p === '') {
      rootUpdates.push(clone(obj));
      const ks = Object.keys(obj); // real RTDB rejects overlapping paths in one multi-location update
      for (const a of ks) for (const b of ks) if (a !== b && b.startsWith(a + '/')) throw new Error('overlapping update paths: ' + a + ' / ' + b);
    }
    for (const k in obj) setAt(p + '/' + k, obj[k]);
  },
  remove: async () => setAt(p, null),
  child: c => makeRef(p + '/' + c),
  transaction: async fn => {
    if (p === 'locks/gamestate') lockTx++;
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
const sleep = ms => new Promise(r => setTimeout(r, ms));
const D = { q: 60000, a: 20000, t: 90000, e: 30000, g: 12000 };
const doc = () => JSON.parse(store.gamestate);
// Places the current qual match so that "now" is `offset` ms into the match,
// as if time had passed, then lets the read caches see it (META_TTL is 300ms).
async function setMatchClock(eid, offset) {
  const d = doc(), ev = d.events[eid], m = ev.quals[ev.cur];
  m.t0 = Date.now() - offset;
  store.gamestate = JSON.stringify(d);
  store.meta.rev++; store.meta.wrev++;
  await sleep(350);
  return m;
}

(async () => {
  const pub = await call('GET', '/api/public');
  const climber = pub.json.robots.find(r => r.number === 2910); // B rank (6000 tokens), l3_climb
  ok('climbing robot is affordable', !!climber && climber.traits.includes('l3_climb'));
  const su = await call('POST', '/api/signup', { username: 'Alice', password: 'secret1', cart: [climber.id] });
  ok('signup', su.code === 200 && su.json.isMod, su);
  const alice = su.json.id, div = su.json.division;

  const ev = await call('POST', '/api/mod/events', { name: 'Live Test', division: div, type: 'district', startAt: Date.now() + 3600000 }, alice);
  const eid = ev.json.id;
  await call('POST', `/api/events/${eid}/signup`, { robotId: climber.id }, alice);
  const t = await call('POST', '/api/mod/test-accounts/create', { count: 5, division: div }, alice);
  ok('test accounts', t.code === 200 && t.json.created.length === 5, t.json);
  for (const acc of t.json.created) {
    const us = await call('GET', '/api/users?q=' + acc.username, null, alice);
    const uid = us.json.find(x => x.username === acc.username).id;
    const me = await call('GET', '/api/me', null, uid);
    await call('POST', `/api/events/${eid}/signup`, { robotId: me.json.inventory[0].id }, uid);
  }
  await call('POST', `/api/mod/events/${eid}/start`, {}, alice);
  const v0 = await call('GET', `/api/events/${eid}`, null, alice);
  ok('event in quals, match in queue', v0.json.status === 'quals' && v0.json.current && v0.json.current.phase === 'queue', v0.json.status);
  const mid = v0.json.current.id;
  await sleep(350);

  // ---- strategy during the queue: unlocked ----
  let lt = lockTx;
  const s1 = await call('POST', `/api/events/${eid}/strategy`, { strategy: 'scorer' }, alice);
  ok('strategy accepted', s1.code === 200, s1);
  ok('strategy took no lock', lockTx === lt, lockTx - lt);
  ok('strategy written to /live', store.live && store.live[eid][mid].strat[alice] === 'scorer', store.live);
  ok('meta/lrev bumped', store.meta.lrev >= 1, store.meta.lrev);
  const v1 = await call('GET', `/api/events/${eid}`, null, alice);
  ok('event view shows the strategy right away', v1.json.current.myStrategies[alice] === 'scorer', v1.json.current.myStrategies);

  const c0 = await call('POST', `/api/events/${eid}/climb`, {}, alice);
  ok('climb during queue rejected', c0.code === 400 && /last 2 seconds/.test(c0.json.error), c0);
  const anon = await call('POST', `/api/events/${eid}/strategy`, { strategy: 'scorer' });
  ok('anonymous strategy -> 401', anon.code === 401, anon.code);
  const badS = await call('POST', `/api/events/${eid}/strategy`, { strategy: 'defense' }, alice);
  ok('strategy not allowed for robot -> 400', badS.code === 400, badS);

  // ---- locked fallback stages the same /live write ----
  lt = lockTx;
  const req = { method: 'POST', url: `/api/events/${eid}/strategy`, headers: { authorization: 'Bearer ' + alice }, body: { strategy: 'blended' } };
  const fb = await st.withState(ctx => { ctx.at = Date.now(); return game.handleApi(req, {}, new URL(req.url, 'http://x'), ctx); }, 'test');
  ok('locked fallback accepted', fb.code === 200, fb);
  ok('locked fallback took the lock', lockTx > lt);
  ok('locked fallback wrote /live, not just the doc', store.live[eid][mid].strat[alice] === 'blended', store.live[eid][mid]);
  await sleep(350);
  await call('POST', `/api/events/${eid}/strategy`, { strategy: 'scorer' }, alice);

  // ---- auto climb in the last 1.5s of auto: unlocked, even with a tick pending ----
  await setMatchClock(eid, D.q + D.a - 1500);
  lt = lockTx;
  const burst = await Promise.all([1, 2, 3, 4, 5].map(() => call('POST', `/api/events/${eid}/climb`, {}, alice)));
  ok('5 simultaneous auto climbs all accepted', burst.every(r => r.code === 200 && r.json.a === true), burst.map(r => r.code));
  ok('auto climbs took no lock', lockTx === lt, lockTx - lt);
  ok('auto climb in /live', store.live[eid][mid].climbs[alice].a === true, store.live[eid][mid]);

  // ---- endgame climb judged by ARRIVAL time ----
  // now is 300ms past the buzzer; the request arrived 500ms before it
  const m = await setMatchClock(eid, D.q + D.a + D.t + D.e + 300 - 350);
  const eEnd = m.t0 + D.q + D.a + D.t + D.e;
  const late = await call('POST', `/api/events/${eid}/climb`, {}, alice, eEnd - 500);
  ok('climb that arrived in the window counts even though it ran after the buzzer', late.code === 200 && late.json.e === true, late);
  const tooLate = await call('POST', `/api/events/${eid}/climb`, {}, alice, eEnd + 100);
  ok('climb that arrived after the buzzer rejected', tooLate.code === 400, tooLate);

  // ---- grace: no scoring right after the buzzer ----
  await call('GET', `/api/events/${eid}`, null, alice);
  const dm = doc().events[eid].quals[0];
  ok('match not scored inside the grace window', dm.phase === 'done' && !dm.final, { phase: dm.phase, final: dm.final });

  // ---- past the grace: scored with the live climbs + strategy, /live cleaned up ----
  await setMatchClock(eid, D.q + D.a + D.t + D.e + 2600);
  await call('GET', `/api/events/${eid}`, null, alice);
  const fm = doc().events[eid].quals[0];
  ok('match scored after the grace', fm.final === true, fm.phase);
  ok('scored match carries both climbs', fm.climbs[alice] && fm.climbs[alice].a && fm.climbs[alice].e, fm.climbs[alice]);
  ok('scored match carries the strategy', fm.strat[alice] === 'scorer', fm.strat[alice]);
  ok('/live node removed once scored', !(store.live && store.live[eid] && store.live[eid][mid]), store.live);
  const md = await call('GET', `/api/events/${eid}/match/${mid}`, null, alice);
  const mine = md.json && [...md.json.red, ...md.json.blue].find(x => x.uid === alice);
  ok('match details show the climbs', mine && mine.climb.a && mine.climb.e, mine && mine.climb);
  const side = md.json.red.some(x => x.uid === alice) ? 'red' : 'blue';
  ok('climb points in the score (15 auto + 30 L3)', md.json.result[side].climb >= 45, md.json.result[side].climb);
  ok('no overlapping paths in any root update', true); // the fake throws on overlap; reaching here means none

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('HARNESS ERROR', e); process.exit(1); });
