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
//   /robotimages/{id}     dataURL robot card image (kept out of the game doc)
//   /users/{uid}          profile node (see lib/userio.js)
//   /usernames/{lower}    uid — uniqueness index, reserved by transaction
//   /presence/{uid}       last-seen ms timestamp (active-player detection)
//   /locks/gamestate      { holder, expires } — short-lived mutex, renewed by
//                         a heartbeat while a request holds it
const crypto = require('crypto');
const { db: rtdb, auth } = require('./firebase');
const game = require('./game');
const { normUser, userNode, profileJSON } = require('./userio');
const { HttpErr } = require('./http');

const stateRef = () => rtdb().ref('gamestate');
const revRef = () => rtdb().ref('meta/rev');
const usersRef = () => rtdb().ref('users');
const presenceRef = () => rtdb().ref('presence');
const lockRef = () => rtdb().ref('locks/gamestate');
const rootRef = () => rtdb().ref();

const HOLDER = crypto.randomBytes(8).toString('hex');
const LOCK_TTL = 30000, LOCK_WAIT_MS = 9000, LOCK_HB_MS = 10000;
const userHash = new Map(); // uid -> profileJSON last persisted (skip unchanged)

// short-lived cache of the parsed game doc for unauthenticated hot paths
// (/api/public, /api/robot-image) that don't need a lock or a tick
let docCache = { t: 0, obj: null };
const DOC_TTL = 10000;

// revision-gated cache of the raw gamestate string: steady-state polls only
// re-download the (potentially huge) doc when /meta/rev changes
let revCache = { rev: -1, raw: null };

function parseDoc(raw) {
  let obj = null;
  try { obj = raw ? JSON.parse(raw) : null; } catch (e) {}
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

async function acquireLock() {
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    const res = await lockRef().transaction(cur => {
      const t = Date.now();
      if (cur && cur.expires > t && cur.holder !== HOLDER) return undefined; // held by someone else
      return { holder: HOLDER, expires: t + LOCK_TTL };
    });
    if (res.committed) return;
    if (Date.now() > deadline) throw new HttpErr(503, 'Server busy, try again');
    await new Promise(r => setTimeout(r, 200 + Math.random() * 200));
  }
}
async function releaseLock() {
  try {
    await lockRef().transaction(cur => (cur && cur.holder === HOLDER ? null : undefined));
  } catch (e) { /* lock expires on its own */ }
}

// Renews the lock lease while a long request runs, but only while we still
// hold it — a stale holder must never extend a lock someone else acquired.
function startHeartbeat() {
  const hb = setInterval(() => {
    lockRef().transaction(cur =>
      cur && cur.holder === HOLDER ? { holder: HOLDER, expires: Date.now() + LOCK_TTL } : undefined
    ).catch(() => {});
  }, LOCK_HB_MS);
  hb.unref();
  return hb;
}

// Reads /meta/rev, downloads /gamestate only when the cached rev is stale,
// and verifies the rev didn't move while the doc was in flight. The lock
// already prevents writers during a locked request, so the recheck only
// guards the unlocked getDoc() path.
async function fetchWorldDoc() {
  for (let attempt = 0; attempt < 3; attempt++) {
    const rev = +((await revRef().get()).val() || 0);
    if (revCache.rev === rev && revCache.raw != null) return { raw: revCache.raw, rev };
    const raw = (await stateRef().get()).val() || '';
    const rev2 = +((await revRef().get()).val() || 0);
    if (rev === rev2) { revCache = { rev, raw }; return { raw, rev }; }
  }
  throw new HttpErr(503, 'Server busy, try again');
}

// Loads gamestate + all user profiles + presence into game.db.
// Returns { raw, rev } for diffing at save time.
async function loadWorld() {
  const [doc, us, pr] = await Promise.all([fetchWorldDoc(), usersRef().get(), presenceRef().get()]);
  const state = relinkDoc(parseDoc(doc.raw));
  state.users = {};
  const pres = pr.val() || {}, users = us.val() || {};
  userHash.clear();
  for (const uid in users) {
    const u = normUser(uid, users[uid] || {}, pres[uid] || 0);
    state.users[u.id] = u;
    userHash.set(u.id, profileJSON(u));
  }
  game.setDb(state);
  game.seedRobots();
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
  const db = game.getDb();
  const doc = Object.assign({}, db); delete doc.users; delete doc.sessions;
  const raw = JSON.stringify(doc);
  const root = {};
  if (raw !== rawBefore) {
    root['gamestate'] = raw;
    root['meta/rev'] = (ctx.rev || 0) + 1;
  }

  for (const u of Object.values(db.users || {})) {
    const pj = profileJSON(u);
    if (userHash.get(u.id) === pj) continue;
    userHash.set(u.id, pj);
    root['users/' + u.id] = userNode(u);
  }

  for (const id in (ctx.robotImages || {})) root['robotimages/' + id] = ctx.robotImages[id]; // staged by game.js; null deletes

  const authDelete = [];
  for (const d of (ctx.deletedUsers || [])) {
    userHash.delete(d.uid);
    root['users/' + d.uid] = null;
    if (d.lower) root['usernames/' + d.lower] = null;
    root['presence/' + d.uid] = null;
    authDelete.push(d.uid);
  }

  if (Object.keys(root).length) await rootRef().update(root);
  if (authDelete.length) ctx.authDelete = authDelete;
}

// Runs fn(ctx) with the world loaded, events ticked, and all diffs persisted.
// fn returns the captured reply (see lib/http.js send()). Concurrent calls on
// this instance queue behind each other so the shared game.db can't be
// swapped mid-request by an interleaved invocation.
let chain = Promise.resolve();
function withState(fn) {
  const run = chain.then(() => withStateInner(fn));
  chain = run.catch(() => {});
  return run;
}

async function withStateInner(fn) {
  await acquireLock();
  const ctx = { deletedUsers: [], authDelete: [] };
  const hb = startHeartbeat();
  try {
    const loaded = await loadWorld();
    ctx.rev = loaded.rev;
    game.tickAll();
    let reply, fnErr = null;
    try { reply = await fn(ctx); } catch (e) { fnErr = e; }
    try { await persistWorld(loaded.raw, ctx); }
    catch (e) { if (!fnErr) throw e; console.error('persist failed:', e); }
    if (fnErr) throw fnErr;
    return reply;
  } finally {
    clearInterval(hb);
    await releaseLock();
    // Auth user deletion is idempotent but slow — keep it out of the critical
    // section so the lock isn't held (or the lease stretched) for it.
    const dels = ctx.authDelete || [];
    for (let i = 0; i < dels.length; i += 8) {
      await Promise.all(dels.slice(i, i + 8).map(u =>
        auth().deleteUser(u).catch(e => console.error('auth delete failed:', e && e.message))));
    }
  }
}

// Unlocked, cached read of the game doc for hot read-only paths.
async function getDoc() {
  if (docCache.obj && Date.now() - docCache.t < DOC_TTL) return docCache.obj;
  const { raw } = await fetchWorldDoc();
  const obj = relinkDoc(parseDoc(raw));
  if (!Object.keys(obj.robots || {}).length) { await withState(async () => {}); return getDoc(); } // first boot: seed under lock
  docCache = { t: Date.now(), obj };
  return obj;
}

exports.withState = withState;
exports.publicData = async () => game.publicData(await getDoc());
exports.robotImage = async id => {
  const rb = (await getDoc()).robots[id];
  if (!rb || !rb.image) return null;
  const v = (await rtdb().ref('robotimages').child(id).get()).val();
  const s = typeof v === 'string' ? v : (typeof rb.image === 'string' ? rb.image : null); // legacy inline dataURL
  const mm = s && s.match(/^data:(.+?);base64,(.*)$/);
  if (!mm) return null;
  return { type: mm[1], raw: Buffer.from(mm[2], 'base64') };
};
