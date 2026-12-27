'use strict';
// World persistence for serverless: a single RTDB lock serializes the
// load -> tick -> mutate -> save cycle so concurrent function instances can't
// clobber each other (same guarantee the old single-process server had).
// Requests on one instance are additionally serialized through a promise
// chain, since Vercel Fluid can run concurrent invocations per instance.
//
// RTDB layout:
//   /gamestate            JSON string of the HOT game doc (robots, live and
//                         upcoming events, season, points, seq) — stored as a
//                         string so RTDB never mangles arrays/objects
//   /cold/history         JSON string of the per-player match history
//   /cold/events/{id}     JSON string of one finished (complete/cancelled) event
//                         Cold parts only grow and rarely change, so they are
//                         kept out of /gamestate: a phase tick re-uploads only
//                         the hot doc, and loads re-download cold parts only
//                         when /meta/cgen changes. A doc from before the split
//                         (history + finished events inside /gamestate) is
//                         migrated by the first locked write AFTER COLD_SPLIT=1
//                         is set, in one atomic update. Without the switch the
//                         doc stays whole, as before (see docs/step4-data-split.md).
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
//   /live/{eid}/{mid}     { strat: {uid: s}, climbs: {uid: {a, e}} } — live match
//                         actions written WITHOUT the lock (tryLive); merged into
//                         the doc on every load and deleted once the match is scored
//   /meta/lrev            number, bumped on every /live write — lets the read
//                         cache re-merge /live without reloading the world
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
const liveRef = () => rtdb().ref('live');
const coldRef = () => rtdb().ref('cold');
const ARCHIVED = new Set(['complete', 'cancelled']); // event statuses that move to /cold
// Finished ranked matches are deleted minutes later (lib/ranked.js), so they stay
// hot: moving them would make every instance re-download /cold twice per match.
const archived = ev => !!ev && ev.type !== 'ranked' && ARCHIVED.has(ev.status);
// The split only STARTS when COLD_SPLIT=1 is set (previews share the live
// database, so a preview must never migrate it by accident). Once a database
// is split (/cold exists), it stays split whatever the switch says: writing
// history back into /gamestate would fork it from /cold.
// "Already split" is read from /cold itself, not from /meta/crev.
const splitOn = (ctx, cb) => process.env.COLD_SPLIT === '1' || cb.history != null || Object.keys(cb.events).length > 0;
const rootRef = () => rtdb().ref();

const HOLDER = crypto.randomBytes(8).toString('hex');
const LOCK_TTL = 30000, LOCK_WAIT_MS = 9000, LOCK_HB_MS = 10000;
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
const readStats = { served: 0, stale: 0, fbTick: 0, tickBusy: 0, fbUnseeded: 0, fbUnknown: 0, live: 0, fbLive: 0 };
let unlockedOps = 0; // RTDB ops on non-locked paths (tryRead refreshes, getDoc)
const sizes = { gamestate: 0, users: 0, presence: 0, cold: 0 };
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

async function acquireLock(ctx, waitMs) {
  const deadline = Date.now() + (waitMs === undefined ? LOCK_WAIT_MS : waitMs); // waitMs 0 = one try
  for (;;) {
    op(ctx);
    const res = await lockRef().transaction(cur => {
      const t = Date.now();
      if (cur && cur.expires > t && cur.holder !== HOLDER) return undefined; // held by someone else
      return { holder: HOLDER, expires: t + LOCK_TTL };
    });
    if (res.committed) return;
    if (Date.now() > deadline) throw busy('lock-wait');
    await new Promise(r => setTimeout(r, 50 + Math.random() * 50)); // short: a lock turn is now well under a second
  }
}
async function releaseLock(ctx) {
  try {
    op(ctx);
    await lockRef().transaction(cur => (cur && cur.holder === HOLDER ? null : undefined));
  } catch (e) { /* lock expires on its own */ }
}

// Renews the lock lease while a long request runs, but only while we still
// hold it — a stale holder must never extend a lock someone else acquired.
function startHeartbeat(ctx) {
  const hb = setInterval(() => {
    op(ctx);
    lockRef().transaction(cur =>
      cur && cur.holder === HOLDER ? { holder: HOLDER, expires: Date.now() + LOCK_TTL } : undefined
    ).catch(() => {});
  }, LOCK_HB_MS);
  hb.unref();
  return hb;
}

async function readMeta(ctx) {
  op(ctx);
  const m = (await metaRef().get()).val() || {};
  return { rev: +m.rev || 0, wrev: +m.wrev || 0, urev: +m.urev || 0, lrev: +m.lrev || 0, crev: +m.crev || 0, cgen: typeof m.cgen === 'string' ? m.cgen : '' };
}

// Reads /meta, downloads /gamestate only when the cached rev is stale,
// and verifies the rev didn't move while the doc was in flight. The lock
// already prevents writers during a locked request, so the recheck only
// guards the unlocked paths (getDoc, readWorld).
async function fetchWorldDoc(ctx) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const m = await readMeta(ctx);
    if (revCache.rev === m.rev && revCache.raw != null) return { raw: revCache.raw, rev: m.rev, wrev: m.wrev, urev: m.urev, crev: m.crev, cgen: m.cgen };
    op(ctx);
    const raw = (await stateRef().get()).val() || '';
    if (PERF) sizes.gamestate = raw.length;
    const m2 = await readMeta(ctx);
    if (m.rev === m2.rev) { revCache = { rev: m.rev, raw }; return { raw, rev: m.rev, wrev: m2.wrev, urev: m2.urev, crev: m2.crev, cgen: m2.cgen }; }
  }
  throw busy('worlddoc-retry');
}

// Cold parts as raw strings: { history: string|null, events: { id: string } }.
// Cached by /meta/cgen, a random id written with every cold write (crev is a
// human-readable counter). Counters can come back with an old value when a
// backup is imported; a random id can't name two different contents, so a
// warm server never serves a cached /cold the database no longer holds.
// Kept as strings and parsed
// per load, so a request that mutates them and then fails to persist can't
// leave its changes in the cache.
const NO_COLD = { history: null, events: {} };
let coldCache = { gen: null, data: null };
async function fetchCold(gen, ctx) {
  if (coldCache.data && coldCache.gen === gen) return coldCache.data;
  op(ctx);
  const v = (await coldRef().get()).val() || {};
  const data = { history: typeof v.history === 'string' ? v.history : null, events: {} };
  for (const id in v.events || {}) if (typeof v.events[id] === 'string') data.events[id] = v.events[id];
  if (PERF) sizes.cold = (data.history || '').length + Object.values(data.events).reduce((n, x) => n + x.length, 0);
  coldCache = { gen, data };
  return data;
}
// Folds cold parts into a parsed hot doc. History in both places (only after a
// partial rollback: old code appending to /gamestate while /cold still exists)
// is kept from both, cold rows first, so the next persist can't drop either.
function mergeCold(obj, cold) {
  if (!cold) return obj;
  if (cold.history != null) {
    try {
      const h = JSON.parse(cold.history);
      if (Array.isArray(h)) obj.history = h.concat(Array.isArray(obj.history) ? obj.history : []);
    } catch (e) { /* keep the doc's */ }
  }
  obj.events = obj.events || {};
  for (const id in cold.events) {
    if (obj.events[id]) continue;
    try { const ev = JSON.parse(cold.events[id]); if (ev && typeof ev === 'object') obj.events[id] = ev; } catch (e) { /* skip a corrupt entry */ }
  }
  return obj;
}

// Builds the in-memory world (game doc + users) from raw RTDB values.
function buildState(raw, users, pres, cold) {
  const t = PERF ? perfNow() : 0;
  const state = relinkDoc(mergeCold(parseDoc(raw), cold));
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
// Round trips matter here: every one is paid while holding the global lock.
// Sequence: /meta, then doc + users + presence + /live in parallel, then one
// /meta recheck. The doc needs no read-verify-read dance (fetchWorldDoc) under
// the lock, since the lock already keeps every gamestate writer out.
async function loadWorld(ctx) {
  const m = await readMeta(ctx);
  const docP = revCache.rev === m.rev && revCache.raw != null ? Promise.resolve(revCache.raw)
    : (op(ctx), stateRef().get().then(snap => { const raw = snap.val() || ''; if (PERF) sizes.gamestate = raw.length; return raw; }));
  const [raw, us, pr, lv, cold] = await Promise.all([docP, fetchUsers(m.urev, ctx), (op(ctx), presenceRef().get()), (op(ctx), liveRef().get()), fetchCold(m.cgen, ctx)]);
  fence(ctx); // a timed-out request must not install its stale world over a newer one
  const m2 = await readMeta(ctx);
  if (m2.rev !== m.rev || m2.cgen !== m.cgen) throw busy('worlddoc-retry'); // only possible if the lock was lost mid-load
  const doc = { raw, rev: m.rev, wrev: m2.wrev, urev: m2.urev, crev: m.crev };
  ctx.coldBefore = cold;
  revCache = { rev: m.rev, raw };
  // profiles may have moved mid-load: don't pair a stale users snapshot with
  // the revision we just read
  const users = m2.urev === m.urev ? us : (op(ctx), (await usersRef().get()).val()) || {};
  if (PERF) sizes.presence = JSON.stringify(pr.val() || {}).length;
  fence(ctx); // these reads were the last awaits — a request that timed out
  // during them must not install its stale world over a newer committed write
  const state = buildState(doc.raw, users, pr.val() || {}, cold);
  userHash.clear();
  for (const u of Object.values(state.users)) userHash.set(u.id, profileJSON(u));
  game.setDb(state);
  game.seedRobots();
  ctx.liveLoaded = lv.val() || {};
  game.mergeLive(ctx.liveLoaded); // unlocked strategy picks + climbs join the doc before tick/finalize
  docCache = { t: Date.now(), obj: state };
  return doc;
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
  const cb = ctx.coldBefore || NO_COLD;
  const split = splitOn(ctx, cb);
  const doc = Object.assign({}, db); delete doc.users; delete doc.sessions;
  const hotEv = {}, coldEv = {};
  if (split) {
    delete doc.history;
    for (const id in db.events || {}) (archived(db.events[id]) ? coldEv : hotEv)[id] = db.events[id];
    doc.events = hotEv;
  }
  const tStr = PERF ? perfNow() : 0;
  const raw = JSON.stringify(doc);
  const coldNow = { history: JSON.stringify(db.history || []), events: {} };
  for (const id in coldEv) coldNow.events[id] = JSON.stringify(coldEv[id]);
  if (PERF) cpu.stringify += perfNow() - tStr;
  const root = {};

  // cold parts: write only what changed (with COLD_SPLIT=1, the first write
  // moves history + finished events out of /gamestate, atomically with it)
  let coldChanged = false;
  if (split) {
    if (coldNow.history !== cb.history) { root['cold/history'] = coldNow.history; coldChanged = true; }
    for (const id in coldNow.events) if (coldNow.events[id] !== cb.events[id]) { root['cold/events/' + id] = coldNow.events[id]; coldChanged = true; }
    for (const id in cb.events) if (coldNow.events[id] === undefined) { root['cold/events/' + id] = null; coldChanged = true; }
  }
  if (coldChanged) { root['meta/crev'] = (ctx.crev || 0) + 1; root['meta/cgen'] = crypto.randomBytes(8).toString('hex'); }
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

  // /live: drop nodes of matches that are now scored (or gone), and write any
  // strategy/climb this locked request accepted. A leaf under a node being
  // deleted is skipped: RTDB rejects overlapping paths in one update.
  // Writes INTO a match's /live node go through transactions, like tryLive's:
  // a plain update to a path under a node with a transaction in flight makes
  // the Firebase SDK cancel that transaction (a player's pick would fail).
  // A scored match's inbox is shrunk to { closed: true } only once its score
  // was already in the database when this turn loaded (finalAtLoad): a match
  // scored THIS turn keeps its sealed inbox until a later locked turn. So if
  // this turn's update fails, the retry still scores every accepted pick and
  // climb, and nothing runs after the update commits (no step that could time
  // out and turn a committed request into a retryable 503).
  const done = game.liveDone(ctx.liveLoaded), liveDel = done.del.concat(done.close);
  for (const p of done.del) root[p] = null; // whole events that ended: no live writes can be pending
  const liveTx = [];
  for (const p of done.close) if (ctx.finalAtLoad && ctx.finalAtLoad.has(p)) liveTx.push(() => closeNode(p, ctx)); // keep refusing late writes to a scored match
  for (const p in (ctx.live || {})) {
    if (liveDel.some(d => p.startsWith(d + '/'))) continue;
    const v = ctx.live[p];
    liveTx.push(async () => { op(ctx); if (!(await writeLive(p, v, ctx))) throw busy('live-closed'); });
  }
  const liveChanged = done.del.length > 0 || liveTx.length > 0;
  if (liveChanged) root['meta/lrev'] = ServerValue.increment(1);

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
  if (liveTx.length) { // committed before the update below; a strategy/climb is idempotent if the update then fails
    // fence before EACH one: a request that timed out while an earlier one
    // stalled must not start a staged write once the lock is someone else's
    for (const tx of liveTx) { fence(ctx); await tx(); }
    fence(ctx); // these awaits ran after the top fence check: re-check before the update
  }
  if (Object.keys(root).length) {
    root['meta/wrev'] = ctx.wrev + 1;
    op(ctx);
    await rootRef().update(root);
    ctx.wrev++;
    if (docChanged && !ctx.dead) revCache = { rev: root['meta/rev'], raw };
    if (coldChanged && !ctx.dead) coldCache = { gen: root['meta/cgen'], data: coldNow };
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

// The lock-wait budget runs from the moment a request is QUEUED, not from when
// its turn on this chain starts. Otherwise k requests waiting behind a busy
// lock each spend a fresh budget in turn, and the k-th one answers 503 only
// after k x LOCK_WAIT_MS (a user saw 17-50 s before "Server busy" while the log
// said 9 s) — all the while the instance's chain, and every request behind it,
// stays wedged.
let chain = Promise.resolve();
let lockedPending = 0; // locked requests queued or running on this instance
function withState(fn, label, opts) {
  const queuedAt = Date.now();
  lockedPending++;
  const run = chain.then(() => withStateInner(fn, label, opts, queuedAt));
  chain = run.catch(() => {});
  chain.then(() => { lockedPending--; });
  return run;
}

// The whole load -> tick -> handle -> persist cycle is time-boxed under the
// function's maxDuration: a stalled RTDB/Auth call must not wedge this
// instance's serialized chain — or keep the lock's heartbeat renewing forever
// — until the platform kills the invocation. On timeout the heartbeat stops,
// the lock is released or allowed to expire, and the request fails retryable.
const WORK_TIMEOUT = +(process.env.STATE_WORK_TIMEOUT_MS || 50000);
const READ_TIMEOUT = +(process.env.STATE_READ_TIMEOUT_MS || 8000);
async function withStateInner(fn, label, opts, queuedAt) {
  const T = { label: label || '' };
  const t0 = perfNow(), t0Wall = Date.now();
  const cpu0 = PERF ? { ...cpu } : null;
  const ctx = { deletedUsers: [], authDelete: [], ops: 0 };
  let rec = null;
  try {
    if (opts && opts.skip && opts.skip()) throw busy('skipped'); // its caller stopped waiting before it got a turn
    const budget = opts && opts.lockWait !== undefined ? opts.lockWait : LOCK_WAIT_MS;
    const remaining = budget - (Date.now() - (queuedAt || t0Wall));
    // A budget that ran out while queued must answer 503 now: acquireLock treats 0
    // as "one attempt", and a queue of expired waiters would each still pay a
    // Firebase round trip, one after another. Only an explicit lockWait: 0 (the
    // phase tickers) means a single try.
    if (budget > 0 && remaining <= 0) throw busy('lock-wait');
    await withTimeout(acquireLock(ctx, Math.max(0, remaining)), 15000);
    T.lockWait = perfNow() - t0;
    const hb = startHeartbeat(ctx);
    try {
      worldCache = null; // this request may change the world; republish it only after a successful persist
      const reply = await withTimeout((async () => {
        const loaded = await loadWorld(ctx);
        ctx.rev = loaded.rev;
        ctx.wrev = loaded.wrev;
        ctx.urev = loaded.urev;
        ctx.crev = loaded.crev;
        ctx.finalAtLoad = game.finalLivePaths(); // before the tick scores anything
        T.load = perfNow() - t0 - T.lockWait;
        const tickAt = Date.now();
        await closeLive(game.dueToScore(tickAt), ctx); // a match is scored only after its /live inbox is closed
        game.withClock(tickAt, () => game.tickAll());
        T.tick = perfNow() - t0 - T.lockWait - T.load;
        let reply, fnErr = null;
        try { reply = await fn(ctx); } catch (e) { fnErr = e; }
        T.fn = perfNow() - t0 - T.lockWait - T.load - T.tick;
        try {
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
      rec = { ...T, ops: ctx.ops, total: perfNow() - t0, ok: true };
      return reply;
    } finally {
      ctx.dead = true; // fence off any work still running past a timeout
      clearInterval(hb);
      await withTimeout(releaseLock(ctx), 3000).catch(() => {});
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
    rec = { ...T, ops: ctx.ops, total: perfNow() - t0, ok: false, err: e.code || 500, why: e.why || 'other' };
    throw e;
  } finally {
    if (PERF && rec) {
      if (cpu0) rec.cpu = { parse: +(cpu.parse - cpu0.parse).toFixed(1), build: +(cpu.build - cpu0.build).toFixed(1), stringify: +(cpu.stringify - cpu0.stringify).toFixed(1) };
      console.log('PERF_LOCK', JSON.stringify({ inst: INST, ...rec, label: safeLabel(rec.label) }));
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
    if (worldCache && worldCache.wrev === m.wrev && worldCache.urev === m.urev) {
      if (worldCache.lrev !== m.lrev) { // only /live moved: re-merge it, no world reload (merges are idempotent)
        op();
        const lv = (await liveRef().get()).val() || {};
        game.withDb(worldCache.state, () => game.mergeLive(lv));
        worldCache.lrev = m.lrev;
      }
      worldCache.checkedAt = Date.now(); return worldCache;
    }
    const [doc, us, pr, lv, cold] = await Promise.all([fetchWorldDoc(), fetchUsers(m.urev), (op(), presenceRef().get()), (op(), liveRef().get()), fetchCold(m.cgen)]);
    const m2 = await readMeta();
    if (m2.wrev !== m.wrev || m2.urev !== m.urev || m2.cgen !== m.cgen) continue; // a write landed mid-load: retry
    const t = Date.now(), state = buildState(doc.raw, us, pr.val() || {}, cold);
    game.withDb(state, () => game.mergeLive(lv.val() || {}));
    return (worldCache = { wrev: m.wrev, urev: m.urev, lrev: m.lrev, state, checkedAt: t, presT: t });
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
const READ_ROUTES = /^\/api\/(me|events|users|ranked|events\/\d+|events\/\d+\/match\/\d+|users\/[^/]+|robots\/\d+|district\/\w+)$/;

// Phase-boundary stampede guard. When a tick is due (a match phase ended, an
// event is due to start, a pick timed out...), every client tends to poll at
// that same moment. Only ONE request per instance (at most every KICK_MS)
// becomes the "ticker" and takes the locked path, and even it only tries the
// lock once; everyone else is served the cached world right away. Match views
// project the phase from the clock (game.js matchView), so a not-yet-ticked
// cache still shows the right phase; only persisted steps (scores, the next
// match, selection turns) appear once the ticker or any other locked request
// has run.
const TICK = { tick: true };
const KICK_MS = 250;
let tickRun = false, catching = false, lastKick = 0;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const TIMED_OUT = Symbol('timed-out');
// Stops WAITING for p after ms; p itself is left running (and its rejection handled).
const within = (p, ms) => new Promise(res => {
  const t = setTimeout(() => res(TIMED_OUT), Math.max(0, ms));
  p.then(v => { clearTimeout(t); res(v); }, () => { clearTimeout(t); res(null); });
});
const due = c => game.withDb(c.state, () => game.needsTick());

// Revalidates the cached world against /meta/wrev NOW, skipping the META_TTL
// window, and reloads it (outside the lock, shared by concurrent callers) if
// another instance wrote. Cache that merely lags behind a tick somebody else
// already ran is the common case right after a phase boundary.
async function catchUp() {
  if (worldCache) worldCache.checkedAt = 0;
  return freshWorld();
}

// Returns a reply descriptor, TICK when this request should run the pending
// tick, or null when the request must take the locked path.
async function tryRead(req, res, url, force) {
  if (req.method !== 'GET' || !READ_ROUTES.test(url.pathname)) return null;
  const uid = await game.resolveUid(req);
  let c = await freshWorld();
  if (!c || !Object.keys(c.state.robots || {}).length) { readStats.fbUnseeded++; return null; } // not seeded yet
  if (uid && !c.state.users[uid]) { readStats.fbUnknown++; return null; } // unknown to the cache: let the locked path decide
  if (!force && due(c)) {
    if (!tickRun && !catching && Date.now() - lastKick > KICK_MS) {
      lastKick = Date.now();
      // Before paying a full locked cycle (lock + load + persist) for the tick,
      // check that another instance hasn't already run it. Without this every
      // instance whose cache lagged took the lock in turn, each one downloading
      // the whole game doc just to find nothing left to do.
      catching = true;
      try { c = await catchUp(); } finally { catching = false; }
      lastKick = Date.now();
      if (!c || !Object.keys(c.state.robots || {}).length) { readStats.fbUnseeded++; return null; }
      if (due(c)) { readStats.fbTick++; return TICK; }
      readStats.served++;
    } else readStats.stale++;
  } else readStats.served++;
  // handleApi runs synchronously for these routes (uid is pre-resolved), so the
  // db swap cannot interleave with another request on this instance
  return game.withDb(c.state, () => game.handleApi(req, res, url, { uid }));
}

// Unlocked strategy/climb writes. These are the actions players fire all at
// once inside short windows (a 2 s climb window, the queue's strategy draft),
// so they must not queue behind the ~5 s global lock. The request is checked
// against the cached world at its ARRIVAL time, then one small multi-path
// update writes the /live leaf and bumps meta/lrev. Anything the cache can't
// decide (unknown user, a phase change pending) falls back to the locked path,
// which runs the same checks and stages the same /live write.
const LIVE_ROUTE = /^\/api\/events\/\d+\/(strategy|climb)$/;
const LIVE_CATCHUP_MS = 3000;
// Closes the /live inbox of each match about to be scored, in a transaction,
// and folds in exactly what it held at that moment. An unlocked write
// (tryLive) either committed before the close, and is scored, or sees the
// close and is refused: it can never get a 200 and then be left out.
async function closeLive(due, ctx) {
  for (const { eid, mid } of due) {
    let held = null;
    op(ctx);
    const r = await liveRef().child(eid + '/' + mid).transaction(cur => (held = Object.assign({}, cur || {}, { closed: true })));
    if (!r.committed) throw busy('live-close');
    fence(ctx);
    game.mergeLive({ [eid]: { [mid]: held } });
  }
}

// Shrinks a scored match's /live node to { closed: true } (persistWorld).
async function closeNode(path, ctx) {
  op(ctx);
  await liveRef().child(path.split('/').slice(1, 3).join('/')).transaction(() => ({ closed: true }));
}

// Sets one leaf (strat/{uid} or climbs/{uid}/{a|e}) inside a match's /live
// node, unless the node is closed. Returns false when the match was scored.
// ctx (locked path only): the write also aborts if that request has expired.
async function writeLive(path, value, ctx) {
  const parts = path.split('/'); // live, eid, mid, ...leaf
  const node = parts.slice(1, 3).join('/'), leaf = parts.slice(3);
  op();
  const r = await liveRef().child(node).transaction(cur => {
    if (ctx && ctx.dead) return undefined; // abort: the locked request that staged it timed out
    if (cur && cur.closed) return undefined; // abort: scoring already took this match's actions
    const next = JSON.parse(JSON.stringify(cur || {}));
    let o = next;
    for (let i = 0; i < leaf.length - 1; i++) o = o[leaf[i]] = (o[leaf[i]] && typeof o[leaf[i]] === 'object') ? o[leaf[i]] : {};
    o[leaf[leaf.length - 1]] = value;
    return next;
  });
  if (!r.committed && ctx) fence(ctx);
  return !!r.committed;
}

async function tryLive(req, res, url, at) {
  if (req.method !== 'POST' || !LIVE_ROUTE.test(url.pathname)) return null;
  const uid = await game.resolveUid(req);
  if (!uid) return null; // the locked path answers 401
  const B = await game.readBody(req);
  req.body = B; // a fallback re-reads this parsed body, not the already-consumed stream
  let c = await freshWorld();
  const decide = w => w && Object.keys(w.state.robots || {}).length ? game.withDb(w.state, () => game.liveAction(url, uid, B, at)) : null;
  let L = decide(c);
  // The cache couldn't decide — almost always because a phase boundary just
  // passed and it is a tick behind (a new match's strategy window opens the
  // moment the tick that creates the match commits). Falling back to the locked
  // path here sent every such pick to join the lock queue exactly when it was
  // busiest. Instead catch the cache up (someone else's tick, or one lock
  // attempt of our own) for a few seconds, and only then fall back.
  // ONE deadline governs every await below. A refresh or tick that outlasts it
  // keeps running in the background (a refresh publishes a good cache anyway),
  // but this request stops waiting and falls back on time.
  const until = Date.now() + LIVE_CATCHUP_MS, left = () => until - Date.now();
  while (!L && left() > 0) {
    const w = await within(catchUp(), left());
    if (!w || w === TIMED_OUT) break;
    c = w;
    L = decide(c);
    if (L || !due(c)) break; // decided, or nothing is pending: only the locked path can say more (unknown user...)
    // A speculative tick must not queue behind other locked work (it would sit
    // there past our deadline, then take the lock ahead of the real action). If
    // anything is already queued or running, that work ticks anyway: wait for
    // its write to show up in /meta instead.
    if (tickRun || lockedPending > 0) { await sleep(Math.min(100, Math.max(0, left()))); continue; }
    tickRun = true;
    let abandoned = false;
    const tick = withState(async () => ({}), req.method + ' ' + url.pathname + ' (tick)', { lockWait: 0, skip: () => abandoned })
      .catch(() => {}) // lock busy / skipped / failed: the fallback path decides
      .finally(() => { tickRun = false; });
    if (await within(tick, left()) === TIMED_OUT) { abandoned = true; break; } // not started yet -> skipped, never takes the lock later
  }
  if (!L) { readStats.fbLive++; return null; }
  if (!(await withTimeout(writeLive(L.path, L.value), READ_TIMEOUT))) return send(res, 409, { error: 'Too late, this match was already scored' });
  op();
  // tells other instances to re-merge /live; scoring never depends on it (closeLive reads /live itself)
  await withTimeout(rootRef().update({ 'meta/lrev': ServerValue.increment(1) }), READ_TIMEOUT).catch(e => console.error('lrev bump failed', e && e.message));
  readStats.live++;
  // mirror into this instance's cache now, so the client's next poll here shows it
  const reply = game.withDb(c.state, () => L.apply());
  return send(res, 200, reply);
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
  const at = req.arrivedAt || Date.now(); // stamped by api/index.js before any await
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
  const lv = await tryLive(req, res, url, at);
  if (lv) return lv;
  const label = req.method + ' ' + url.pathname;
  const handle = ctx => { ctx.at = at; return game.handleApi(req, res, url, ctx); };
  const r = await tryRead(req, res, url);
  if (r === TICK) {
    // this request runs the pending tick: one lock attempt, no waiting. If the
    // lock is busy, its holder ticks anyway, so serve the cached view instead
    tickRun = true;
    try { return await withState(handle, label + ' (tick)', { lockWait: 0 }); }
    catch (e) {
      if (!(e instanceof HttpErr) || e.why !== 'lock-wait') throw e;
      readStats.tickBusy++;
      return (await tryRead(req, res, url, true)) || withState(handle, label);
    } finally { tickRun = false; }
  }
  return r || withState(handle, label);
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
