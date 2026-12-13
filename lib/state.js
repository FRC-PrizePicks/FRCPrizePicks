'use strict';
// World persistence for serverless: a single RTDB lock serializes the
// load -> tick -> mutate -> save cycle so concurrent function instances can't
// clobber each other (same guarantee the old single-process server had).
// Requests on one instance are additionally serialized through a promise
// chain, since Vercel Fluid can run concurrent invocations per instance.
//
// RTDB layout:
//   /gamestate            JSON string of the whole game doc (robots, events,
//                         season, points, history, seq) — stored as a string so
//                         RTDB never mangles arrays/objects
//   /meta/rev             number, bumped on every gamestate write — lets
//                         readers skip re-downloading the doc when unchanged
//   /meta/wrev            number, bumped on EVERY world write (doc, profiles,
//                         deletions) — gates the lock-free read cache
//   /robotimages/{id}     dataURL robot card image (kept out of the game doc)
//   /users/{uid}          profile node (see lib/userio.js)
//   /usernames/{lower}    uid — uniqueness index, reserved by transaction
//   /presence/{uid}       last-seen ms timestamp (active-player detection)
//   /locks/gamestate      { holder, expires } — short-lived mutex, renewed by
//                         a heartbeat while a request holds it
const crypto = require('crypto');
const { ServerValue } = require('firebase-admin/database');
const { db: rtdb, auth } = require('./firebase');
const game = require('./game');
const { normUser, userNode, profileJSON } = require('./userio');
const { HttpErr, withTimeout, send } = require('./http');

const stateRef = () => rtdb().ref('gamestate');
const metaRef = () => rtdb().ref('meta');
const usersRef = () => rtdb().ref('users');
const presenceRef = () => rtdb().ref('presence');
const lockRef = () => rtdb().ref('locks/gamestate');
const rootRef = () => rtdb().ref();

const HOLDER = crypto.randomBytes(8).toString('hex');
// Short lease + frequent heartbeat: a holder that dies mid-cycle (platform
// kill, stalled call past WORK_TIMEOUT) frees the lock in ~TTL instead of 30s.
// The heartbeat renews every HB while the request is alive, so legit long work
// is unaffected — fencing (ctx.dead) still guards against a stolen lease.
// LOCK_WAIT_MS must exceed LOCK_TTL: a single orphaned lock (release lost to
// an RTDB brownout or a late-committing acquire) then gets ridden out by
// waiters instead of 503ing everyone for the whole TTL window.
const LOCK_TTL = 12000, LOCK_WAIT_MS = 13000, LOCK_HB_MS = 4000;
const userHash = new Map(); // uid -> profileJSON last persisted (skip unchanged)

// ---------- perf instrumentation (PERF_LOG=1) ----------
// JSON lines on stdout; Vercel surfaces them in Runtime Logs. Locked requests
// log one PERF_LOCK line each; read-path fallbacks and payload sizes roll up
// into a PERF_READS line once a minute per instance.
const PERF = !!process.env.PERF_LOG;
const perfNow = () => Number(process.hrtime.bigint()) / 1e6;
// instance id so cold vs warm cycles can be separated in the logs; never log
// raw paths — /api/users/:name would leak usernames
const INST = HOLDER;
const safeLabel = s => String(s || '').replace(/\/api\/users\/[^/?]+/, '/api/users/:name').slice(0, 120);
const readStats = { served: 0, fbTick: 0, fbTickStill: 0, fbUnseeded: 0, fbUnknown: 0 };
let unlockedOps = 0; // RTDB ops on non-locked paths (tryRead refreshes, getDoc)
const sizes = { gamestate: 0, users: 0, presence: 0 };
// ctx-aware op counter: locked requests pass ctx so ops attribute correctly;
// unlocked callers pass nothing and land in unlockedOps instead
const op = ctx => { if (ctx) ctx.ops = (ctx.ops || 0) + 1; else unlockedOps++; };
const busy = (why, msg) => { const e = new HttpErr(503, msg || 'Server busy, try again'); e.why = why; return e; };

// short-lived cache of the parsed game doc for unauthenticated hot paths
// (/api/public, /api/robot-image) that don't need a lock or a tick
let docCache = { t: 0, obj: null };
const DOC_TTL = 10000;

// revision-gated cache of the raw gamestate string: steady-state polls only
// re-download the (potentially huge) doc when /meta/rev changes
let revCache = { rev: -1, raw: null };

// CPU time inside locked cycles, attributed via a module accumulator: the
// locked path is serialized per instance, so a before/after snapshot in
// withStateInner is accurate (unlocked refreshes can add a little noise).
const cpu = { parse: 0, build: 0, stringify: 0 };

function parseDoc(raw) {
  let obj = null;
  const t = PERF ? perfNow() : 0;
  try { obj = raw ? JSON.parse(raw) : null; } catch (e) {}
  if (PERF) cpu.parse += perfNow() - t;
  return obj && typeof obj === 'object' ? obj : game.defaultState();
}

// JSON.stringify duplicated objects that were shared by reference in memory
// (playPO stores the live match in both ev.po.cur and ev.po.matches). After a
// parse they are distinct objects, so finalize() would update only the po.cur
// copy and the bracket copy would never get its result. Relink them.
function relinkDoc(state) {
  for (const ev of Object.values(state.events || {})) {
    const po = ev && ev.po;
    if (po && po.cur) po.cur = (po.matches || []).find(m => m.id === po.cur.id) || null;
  }
  return state;
}

// The lock node carries a per-acquisition token, not just the instance id:
// release/heartbeat only match OUR acquisition, so a late-resolving orphaned
// acquire can never delete a newer request's lock on the same instance.
async function acquireLock(ctx) {
  const deadline = Date.now() + LOCK_WAIT_MS;
  const token = crypto.randomBytes(8).toString('hex');
  // Track who holds the lock across attempts: one repeated holder means a
  // stuck cycle, many rotating holders means genuine contention. Both land in
  // PERF_LOCK so lock-wait 503s can be told apart after the fact.
  const holders = new Set();
  let tries = 0, last = null;
  for (;;) {
    op(ctx); tries++;
    const res = await lockRef().transaction(cur => {
      const t = Date.now();
      if (cur && cur.expires > t && cur.holder !== HOLDER) {
        last = { holder: cur.holder, expires: cur.expires };
        holders.add(cur.holder);
        return undefined; // held by someone else
      }
      return { holder: HOLDER, token, expires: t + LOCK_TTL };
    });
    if (res.committed) { ctx.lockToken = token; return token; }
    if (Date.now() > deadline) {
      const e = busy('lock-wait');
      e.lock = { tries, holders: [...holders].slice(0, 10), last };
      throw e;
    }
    await new Promise(r => setTimeout(r, 75 + Math.random() * 150));
  }
}
async function releaseLock(ctx) {
  // Retry transient failures inline: a single stalled/aborted transaction used
  // to leave the node until TTL (~12s of 503s for every waiter). An aborted
  // transaction means the token no longer matches — the lock is someone else's
  // (or an orphan's) now, so there is nothing of ours left to release.
  for (let i = 0; i < 5; i++) {
    try {
      op(ctx);
      if (i === 0 && !ctx.relPre) {
        const pre = await withTimeout(lockRef().get(), 8000).catch(() => null);
        const v = pre && pre.val();
        ctx.relPre = v ? { h: v.holder === HOLDER, t: v.token === ctx.lockToken, hasTok: 'token' in v, expIn: v.expires - Date.now() } : 'null';
      }
      let saw = null;
      const res = await lockRef().transaction(cur => {
        saw = cur ? { ours: cur.holder === HOLDER, tok: cur.token === ctx.lockToken, hasTok: 'token' in (cur || {}), expIn: cur.expires - Date.now() } : 'null';
        // RTDB transactions run the update fn against the LOCAL cache first
        // and abort instantly on undefined — with no listener on this node the
        // cache is usually empty, so a plain `? null : undefined` release never
        // reached the server (the "stuck holder" orphans). Returning null for
        // absent data is a harmless delete that lets the fn re-run server-side
        // against the authoritative value.
        return !cur || (cur.holder === HOLDER && cur.token === ctx.lockToken) ? null : undefined;
      });
      ctx.rel = res.committed ? 'committed' : 'aborted';
      ctx.relSaw = saw;
      return true; // committed, or aborted because the lock is no longer ours
    } catch (e) {
      ctx.rel = 'threw:' + (e && e.code || e && e.message || 'err');
      if (i === 4) return false;
      await new Promise(r => setTimeout(r, 250));
    }
  }
  return false;
}
// A failed release must not be abandoned: the lock node would sit until TTL
// (~12s) and every waiter would 503. Retry in the background — token-matched,
// so it can never delete a newer request's lock — until it clears or expires.
function releaseLockPersistent(ctx) {
  const till = Date.now() + LOCK_TTL + 3000;
  const iv = setInterval(() => {
    if (Date.now() > till) return clearInterval(iv);
    releaseLock(ctx).then(done => { if (done) clearInterval(iv); }).catch(() => {});
  }, 1000);
  iv.unref();
}

// Renews the lock lease while a long request runs, but only while we still
// hold it — a stale holder must never extend a lock someone else acquired.
// An aborted renew means the server saw a node that isn't ours: our lease was
// lost (frozen instance, expired TTL, someone else acquired). Fence the
// request immediately — without this, persistWorld could overwrite whatever
// the new holder committed during the gap between lease loss and WORK_TIMEOUT.
function startHeartbeat(ctx) {
  const hb = setInterval(() => {
    op(ctx);
    lockRef().transaction(cur =>
      cur && cur.holder === HOLDER && cur.token === ctx.lockToken
        ? { holder: HOLDER, token: ctx.lockToken, expires: Date.now() + LOCK_TTL }
        // same local-cache abort trap as releaseLock: on a cold cache return an
        // already-expired node so the transaction reaches the server, which
        // re-runs this fn against the real value (renew if ours, abort else)
        : !cur ? { holder: HOLDER, token: ctx.lockToken, expires: 0 } : undefined
    ).then(res => { if (res && res.committed === false) ctx.dead = true; }).catch(() => {});
  }, LOCK_HB_MS);
  hb.unref();
  return hb;
}

async function readMeta(ctx) {
  op(ctx);
  const m = (await withTimeout(metaRef().get(), 8000)).val() || {};
  return { rev: +m.rev || 0, wrev: +m.wrev || 0, urev: +m.urev || 0 };
}

// Reads /meta, downloads /gamestate only when the cached rev is stale,
// and verifies the rev didn't move while the doc was in flight. The lock
// already prevents writers during a locked request, so the recheck only
// guards the unlocked paths (getDoc, readWorld).
// trustedRev: callers holding the lock pass the rev they already read — no
// writer can move rev while the lock is held, so the torn-read recheck and
// its extra /meta round trips are skipped entirely.
async function fetchWorldDoc(ctx, trustedRev) {
  if (trustedRev != null) {
    if (revCache.rev === trustedRev && revCache.raw != null) return { raw: revCache.raw, rev: trustedRev };
    op(ctx);
    const raw = (await stateRef().get()).val() || '';
    if (PERF) sizes.gamestate = raw.length;
    revCache = { rev: trustedRev, raw };
    return { raw, rev: trustedRev };
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const m = await readMeta(ctx);
    if (revCache.rev === m.rev && revCache.raw != null) return { raw: revCache.raw, rev: m.rev, wrev: m.wrev, urev: m.urev };
    op(ctx);
    const raw = (await stateRef().get()).val() || '';
    if (PERF) sizes.gamestate = raw.length;
    const m2 = await readMeta(ctx);
    if (m.rev === m2.rev) { revCache = { rev: m.rev, raw }; return { raw, rev: m.rev, wrev: m2.wrev, urev: m2.urev }; }
  }
  throw busy('worlddoc-retry');
}

// Builds the in-memory world (game doc + users) from raw RTDB values.
function buildState(raw, users, pres) {
  const t = PERF ? perfNow() : 0;
  const state = relinkDoc(parseDoc(raw));
  state.users = {};
  for (const uid in users) {
    const u = normUser(uid, users[uid] || {}, pres[uid] || 0);
    state.users[u.id] = u;
  }
  if (PERF) cpu.build += perfNow() - t;
  return state;
}

// /users is revisioned by meta/urev (bumped by persistWorld on profile writes
// and by unlocked provisioning/deletion), so repeat loads skip re-downloading
// the whole tree — it only grows, and every poll used to pay for it.
let usersCache = { urev: -1, users: null };
async function fetchUsers(urev, ctx) {
  if (usersCache.users && usersCache.urev === urev) return usersCache.users;
  op(ctx);
  const us = (await usersRef().get()).val() || {};
  if (PERF) sizes.users = JSON.stringify(us).length;
  usersCache = { urev, users: us };
  return us;
}

// Loads gamestate + all user profiles + presence into game.db.
// Returns { raw, rev, wrev, urev } for diffing at save time.
async function loadWorld(ctx) {
  const m = await readMeta(ctx);
  // Under the lock rev/wrev cannot move, so fetchWorldDoc trusts m.rev and
  // skips its rechecks; only urev can still move (unlocked provisioning bumps
  // it directly), which is why the trailing readMeta stays.
  const [doc, us, pr] = await withTimeout(Promise.all([fetchWorldDoc(ctx, m.rev), fetchUsers(m.urev, ctx), (op(ctx), presenceRef().get())]), 15000);
  fence(ctx); // a timed-out request must not install its stale world over a newer one
  const m2 = await readMeta(ctx);
  // profiles may have moved mid-load: don't pair a stale users snapshot with
  // the revision we just read
  const users = m2.urev === m.urev ? us : (op(ctx), (await withTimeout(usersRef().get(), 8000)).val()) || {};
  if (PERF) sizes.presence = JSON.stringify(pr.val() || {}).length;
  fence(ctx); // these reads were the last awaits — a request that timed out
  // during them must not install its stale world over a newer committed write
  const state = buildState(doc.raw, users, pr.val() || {});
  userHash.clear();
  for (const u of Object.values(state.users)) userHash.set(u.id, profileJSON(u));
  game.setDb(state);
  game.seedRobots();
  docCache = { t: Date.now(), obj: state };
  return { raw: doc.raw, rev: doc.rev, wrev: m2.wrev, urev: m2.urev };
}

// Writes back only what changed, as ONE root-level multi-location update so
// the game doc, its revision, and every touched profile commit atomically:
//   'gamestate' + 'meta/rev'   when the doc changed
//   'users/{uid}'              changed profiles (userHash diff)
//   'users/{uid}': null etc.   deletions (null deletes in an RTDB update)
// Firebase Auth deletions can't join the RTDB transaction, so their uids are
// collected on ctx.authDelete and removed by withState after the lock is out.
async function persistWorld(rawBefore, ctx) {
  fence(ctx); // everything up to the update() below is synchronous, so the check holds
  const db = game.getDb();
  const doc = Object.assign({}, db); delete doc.users; delete doc.sessions;
  const tStr = PERF ? perfNow() : 0;
  const raw = JSON.stringify(doc);
  if (PERF) cpu.stringify += perfNow() - tStr;
  const root = {};
  const docChanged = raw !== rawBefore;
  if (docChanged) {
    root['gamestate'] = raw;
    root['meta/rev'] = (ctx.rev || 0) + 1;
  }

  let usersChanged = false;
  for (const u of Object.values(db.users || {})) {
    const pj = profileJSON(u);
    if (userHash.get(u.id) === pj) continue;
    userHash.set(u.id, pj);
    root['users/' + u.id] = userNode(u);
    usersChanged = true;
  }

  for (const id in (ctx.robotImages || {})) root['robotimages/' + id] = ctx.robotImages[id]; // staged by game.js; null deletes

  const authDelete = [];
  for (const d of (ctx.deletedUsers || [])) {
    userHash.delete(d.uid);
    root['users/' + d.uid] = null;
    if (d.lower) root['usernames/' + d.lower] = null;
    root['presence/' + d.uid] = null;
    authDelete.push(d.uid);
    usersChanged = true;
  }

  ctx.wrev = ctx.wrev || 0;
  // urev rides in the SAME atomic update as the profile writes: a separate
  // bump could fail after the profiles committed, leaving revision-gated
  // readers on a stale /users snapshot that a later edit would write back
  if (usersChanged) root['meta/urev'] = ServerValue.increment(1);
  if (Object.keys(root).length) {
    root['meta/wrev'] = ctx.wrev + 1;
    op(ctx);
    // bounded: a stalled write must fail the request (lock released in
    // withStateInner's finally) rather than hold the lock heartbeating
    await withTimeout(rootRef().update(root), 10000);
    ctx.wrev++;
    if (docChanged && !ctx.dead) revCache = { rev: root['meta/rev'], raw };
  }
  if (authDelete.length) ctx.authDelete = authDelete;
}

// Runs fn(ctx) with the world loaded, events ticked, and all diffs persisted.
// fn returns the captured reply (see lib/http.js send()). Concurrent calls on
// this instance queue behind each other so the shared game.db can't be
// swapped mid-request by an interleaved invocation.
// Fencing: every locked request owns one lock acquisition. When it ends — done,
// failed or timed out — ctx.dead is set BEFORE the lock is released, and every
// step that would touch shared state (swap game.db, userHash, caches) or commit
// to RTDB first checks it. A request that timed out while a read was stalled
// can therefore resume later, but it can no longer install its stale world or
// persist over whatever the next lock holder committed.
function fence(ctx) { if (ctx.dead) throw busy('fenced'); }

let chain = Promise.resolve();
function withState(fn, label) {
  const run = chain.then(() => withStateInner(fn, label));
  chain = run.catch(() => {});
  return run;
}

// The whole load -> tick -> handle -> persist cycle is time-boxed under the
// function's maxDuration: a stalled RTDB/Auth call must not wedge this
// instance's serialized chain — or keep the lock's heartbeat renewing forever
// — until the platform kills the invocation. On timeout the heartbeat stops,
// the lock is released or allowed to expire, and the request fails retryable.
const WORK_TIMEOUT = +(process.env.STATE_WORK_TIMEOUT_MS || 50000);
const READ_TIMEOUT = +(process.env.STATE_READ_TIMEOUT_MS || 8000);
async function withStateInner(fn, label) {
  const T = { label: label || '' };
  const t0 = perfNow();
  const cpu0 = PERF ? { ...cpu } : null;
  const ctx = { deletedUsers: [], authDelete: [], ops: 0, stage: 'acquire' };
  let rec = null;
  try {
    const acq = acquireLock(ctx);
    try {
      await withTimeout(acq, 15000);
    } catch (e) {
      // If the stalled transaction commits after we gave up, it would hold
      // the lock until TTL with nobody releasing it. Release that specific
      // acquisition — token-matched, so it can't touch a newer request's lock.
      acq.then(() => releaseLock(ctx).catch(() => {}), () => {});
      throw e;
    }
    T.lockWait = perfNow() - t0;
    const hb = startHeartbeat(ctx);
    try {
      worldCache = null; // this request may change the world; republish it only after a successful persist
      const reply = await withTimeout((async () => {
        ctx.stage = 'load';
        const loaded = await loadWorld(ctx);
        ctx.rev = loaded.rev;
        ctx.wrev = loaded.wrev;
        ctx.urev = loaded.urev;
        T.load = perfNow() - t0 - T.lockWait;
        ctx.stage = 'tick';
        game.tickAll();
        T.tick = perfNow() - t0 - T.lockWait - T.load;
        let reply, fnErr = null;
        ctx.stage = 'fn';
        try { reply = await fn(ctx); } catch (e) { fnErr = e; }
        T.fn = perfNow() - t0 - T.lockWait - T.load - T.tick;
        try {
          ctx.stage = 'persist';
          await persistWorld(loaded.raw, ctx);
          if (!ctx.dead) { // the post-request state IS the persisted world: share it with lock-free readers
            const t = Date.now();
            worldCache = { wrev: ctx.wrev, state: game.getDb(), checkedAt: t, presT: t };
          }
        } catch (e) { if (!fnErr) throw e; console.error('persist failed:', e); }
        T.persist = perfNow() - t0 - T.lockWait - T.load - T.tick - T.fn;
        if (fnErr) throw fnErr;
        return reply;
      })(), WORK_TIMEOUT);
      rec = { ...T, ops: ctx.ops, total: perfNow() - t0, ok: true, stage: 'done' };
      return reply;
    } finally {
      ctx.dead = true; // fence off any work still running past a timeout
      ctx.stage = 'release';
      clearInterval(hb);
      // When persistWorld's atomic update ran, it already deleted the lock
      // node — this transaction simply finds nothing. When it didn't (no
      // changes, or persist failed), this is the only release path, so a
      // stalled one retries in the background instead of orphaning the lock.
      const released = await withTimeout(releaseLock(ctx), 8000).then(() => true, () => false);
      if (!released) releaseLockPersistent(ctx);
      ctx.relFinal = released ? (ctx.rel || 'ok') : 'retrying';
      // Auth user deletion is idempotent but slow — keep it out of the critical
      // section so the lock isn't held (or the lease stretched) for it.
      const dels = ctx.authDelete || [];
      for (let i = 0; i < dels.length; i += 8) {
        await Promise.all(dels.slice(i, i + 8).map(u =>
          withTimeout(auth().deleteUser(u), 5000).catch(e => console.error('auth delete failed:', e && e.message))));
      }
    }
  } catch (e) {
    if (e instanceof HttpErr && e.code === 503 && !e.why) e.why = 'work-timeout';
    rec = { ...T, ops: ctx.ops, total: perfNow() - t0, ok: false, err: e.code || 500, why: e.why || 'other', stage: ctx.stage };
    if (e.lock) rec.lock = e.lock; // lock-wait diagnostics: who held it, for how long
    throw e;
  } finally {
    if (PERF && rec) {
      if (cpu0) rec.cpu = { parse: +(cpu.parse - cpu0.parse).toFixed(1), build: +(cpu.build - cpu0.build).toFixed(1), stringify: +(cpu.stringify - cpu0.stringify).toFixed(1) };
      const rel = ctx.relFinal ? { rel: ctx.relFinal, relSaw: ctx.relSaw, relPre: ctx.relPre } : {};
      console.log('PERF_LOCK', JSON.stringify({ inst: INST, ...rel, ...rec, label: safeLabel(rec.label) }));
    }
  }
}

// Unlocked, cached read of the game doc for hot read-only paths.
async function getDoc() {
  if (docCache.obj && Date.now() - docCache.t < DOC_TTL) return docCache.obj;
  const { raw } = await fetchWorldDoc();
  const obj = relinkDoc(parseDoc(raw));
  if (!Object.keys(obj.robots || {}).length) { await withState(async () => {}, 'seed'); return getDoc(); } // first boot: seed under lock
  docCache = { t: Date.now(), obj };
  return obj;
}

// ---------- lock-free read path ----------
// Read-only GETs are served from a cached copy of the world, revalidated
// against /meta/wrev (one tiny read, at most every META_TTL ms per instance).
// They take no RTDB lock and run no tick; a request that needs a tick (a match
// phase is due, an event is due to start, ...) or whose user isn't in the cache
// falls back to the locked withState path, which ticks and republishes.
let worldCache = null; // { wrev, state, checkedAt, presT }
let worldLoad = null;  // in-flight validate/load shared by concurrent readers
const META_TTL = 300, PRES_TTL = 3000;

async function refreshWorld() {
  const t0 = Date.now();
  if (worldCache && t0 - worldCache.checkedAt < META_TTL) return worldCache;
  for (let attempt = 0; attempt < 3; attempt++) {
    const m = await readMeta();
    if (worldCache && worldCache.wrev === m.wrev && worldCache.urev === m.urev) { worldCache.checkedAt = Date.now(); return worldCache; }
    const [doc, us, pr] = await Promise.all([fetchWorldDoc(), fetchUsers(m.urev), (op(), presenceRef().get())]);
    const m2 = await readMeta();
    if (m2.wrev !== m.wrev || m2.urev !== m.urev) continue; // a write landed mid-load: retry
    const t = Date.now();
    return (worldCache = { wrev: m.wrev, urev: m.urev, state: buildState(doc.raw, us, pr.val() || {}), checkedAt: t, presT: t });
  }
  return null;
}

async function freshWorld() {
  let p = worldLoad;
  if (!p) {
    p = worldLoad = refreshWorld().finally(() => { if (worldLoad === p) worldLoad = null; });
  }
  const c = await withTimeout(p, READ_TIMEOUT).catch(() => null);
  // A timed-out load never settles, so worldLoad would stay wedged forever —
  // drop it and let the next call retry. The orphaned refresh may still finish
  // and publish a perfectly good cache.
  if (!c) { if (worldLoad === p) worldLoad = null; return null; }
  if (Date.now() - c.presT > PRES_TTL) { // other instances' presence drives active() for selection ticks
    c.presT = Date.now();
    try {
      const pr = (await withTimeout(presenceRef().get(), 5000)).val() || {};
      for (const uid in c.state.users) { const u = c.state.users[uid], t = +pr[uid] || 0; if (t > (u.lastSeen || 0)) u.lastSeen = t; }
    } catch (e) { /* keep the previous presence */ }
  }
  return c;
}

// Moderator routes are deliberately absent: authorization must see the
// freshest /users data, so they always take the locked path, where loadWorld
// re-reads profiles on every request. Serving them from the revision-gated
// cache would let a revoked moderator keep access until wrev propagates.
const READ_ROUTES = /^\/api\/(me|events|users|events\/\d+|events\/\d+\/match\/\d+|users\/[^/]+|robots\/\d+|district\/\w+)$/;

// Returns a reply descriptor, or null when the request must take the locked path.
// When a tick is due, concurrent readers share ONE locked load->tick->persist
// cycle per instance instead of each queueing their own — the stampede fix.
let tickFlight = null;
function flyTick() {
  if (!tickFlight) tickFlight = withState(async () => {}, 'tick').finally(() => { tickFlight = null; });
  return tickFlight;
}

async function tryRead(req, res, url) {
  if (req.method !== 'GET' || !READ_ROUTES.test(url.pathname)) return null;
  const uid = await game.resolveUid(req);
  let c = await freshWorld();
  if (!c || !Object.keys(c.state.robots || {}).length) { readStats.fbUnseeded++; return null; } // not seeded yet
  if (uid && !c.state.users[uid]) { readStats.fbUnknown++; return null; } // unknown to the cache: let the locked path decide
  if (game.withDb(c.state, () => game.needsTick())) {
    readStats.fbTick++;
    await flyTick().catch(() => {}); // the tick republishes worldCache; a failed flight just falls through
    c = await freshWorld();
    if (!c || game.withDb(c.state, () => game.needsTick())) { readStats.fbTickStill++; return null; }
  }
  readStats.served++;
  // handleApi runs synchronously for these routes (uid is pre-resolved), so the
  // db swap cannot interleave with another request on this instance
  return game.withDb(c.state, () => game.handleApi(req, res, url, { uid }));
}

if (PERF) { // once-a-minute rollup per instance; cold starts just log less often
  const iv = setInterval(() => {
    console.log('PERF_READS', JSON.stringify({ inst: INST, ...readStats, unlockedOps, sizes, cpu: { ...cpu } }));
    for (const k in readStats) readStats[k] = 0;
    unlockedOps = 0;
    for (const k in cpu) cpu[k] = 0;
  }, 60000);
  iv.unref();
}

// Serves one stateful API request: lock-free when it can, locked otherwise.
exports.route = async (req, res, url) => {
  // TBA lookup talks to an external API — it must never hold the game lock
  // while a live match is waiting on it, so it auths itself and runs unlocked
  if (req.method === 'GET' && url.pathname === '/api/mod/robots/lookup') return game.tbaLookup(req, res, url);
  // Bulk test-account provisioning is hundreds of Auth/RTDB calls — running it
  // under the lock used to stall every live match. Creation is fully unlocked
  // (profiles land in /users and the next load picks them up); deletion plans
  // unlocked, purges game state under the lock, and lets persistWorld/withState
  // remove the profiles and Auth users.
  // The test-account list is read-only (/users + robot numbers) — serving it
  // unlocked keeps the mod page from queueing a full world cycle behind live
  // traffic on every visit. requireModUid reads the caller's node directly,
  // so revocation is still effective on the next request.
  if (req.method === 'GET' && url.pathname === '/api/mod/test-accounts') return game.listTestAccounts(req, res);
  if (req.method === 'POST' && url.pathname === '/api/mod/test-accounts/create') {
    const r = await game.createTestAccounts(req, res);
    worldCache = null; // unlocked profile writes don't bump wrev — drop the read cache so the new accounts are visible now, not after META_TTL
    return r;
  }
  if (req.method === 'DELETE' && url.pathname === '/api/mod/test-accounts') {
    const plan = await game.testAccountDeletions(req);
    // purgeTestUsers re-checks the caller's mod flag against the freshly
    // loaded world — a revoke landing between the plan and the lock must win
    const purged = await withState(ctx => game.purgeTestUsers(ctx, plan.items, plan.uid), 'DELETE /api/mod/test-accounts');
    return send(res, 200, { deleted: purged.length, skipped: plan.skipped + plan.items.length - purged.length });
  }
  const r = await tryRead(req, res, url);
  return r || withState(ctx => game.handleApi(req, res, url, ctx), req.method + ' ' + url.pathname);
};

exports.safeLabel = safeLabel;
exports.withState = withState;
// Cold path for the boot screen: bound the doc load so a stalled RTDB call
// fails fast instead of pinning the loading screen until maxDuration.
exports.publicData = async () => game.publicData(await withTimeout(getDoc(), 15000));
exports.robotImage = async id => {
  const rb = (await withTimeout(getDoc(), 15000)).robots[id];
  if (!rb || !rb.image) return null;
  const v = (await withTimeout(rtdb().ref('robotimages').child(id).get(), 10000)).val();
  const s = typeof v === 'string' ? v : (typeof rb.image === 'string' ? rb.image : null); // legacy inline dataURL
  const mm = s && s.match(/^data:(.+?);base64,(.*)$/);
  if (!mm) return null;
  return { type: mm[1], raw: Buffer.from(mm[2], 'base64') };
};
