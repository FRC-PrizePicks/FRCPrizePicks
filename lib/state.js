'use strict';
// World persistence for serverless: a single RTDB lock serializes the
// load -> tick -> mutate -> save cycle so concurrent function instances can't
// clobber each other (same guarantee the old single-process server had).
//
// RTDB layout:
//   /gamestate            JSON string of the whole game doc (robots, events,
//                         season, points, history, seq) — stored as a string so
//                         RTDB never mangles arrays/objects
//   /users/{uid}          profile node (see lib/userio.js)
//   /usernames/{lower}    uid — uniqueness index, reserved by transaction
//   /presence/{uid}       last-seen ms timestamp (active-player detection)
//   /locks/gamestate      { holder, expires } — short-lived mutex
const crypto = require('crypto');
const { db: rtdb, auth } = require('./firebase');
const game = require('./game');
const { normUser, userNode, profileJSON } = require('./userio');
const { HttpErr } = require('./http');

const stateRef = () => rtdb().ref('gamestate');
const usersRef = () => rtdb().ref('users');
const presenceRef = () => rtdb().ref('presence');
const lockRef = () => rtdb().ref('locks/gamestate');

const HOLDER = crypto.randomBytes(8).toString('hex');
const LOCK_TTL = 30000, LOCK_WAIT_MS = 9000;
const userHash = new Map(); // uid -> profileJSON last persisted (skip unchanged)

// short-lived cache of the parsed game doc for unauthenticated hot paths
// (/api/public, /api/robot-image) that don't need a lock or a tick
let docCache = { t: 0, obj: null };
const DOC_TTL = 10000;

function parseDoc(raw) {
  let obj = null;
  try { obj = raw ? JSON.parse(raw) : null; } catch (e) {}
  return obj && typeof obj === 'object' ? obj : game.defaultState();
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

// Loads gamestate + all user profiles + presence into game.db.
// Returns the raw gamestate string for diffing at save time.
async function loadWorld() {
  const [gs, us, pr] = await Promise.all([stateRef().get(), usersRef().get(), presenceRef().get()]);
  const raw = gs.val() || '';
  const state = parseDoc(raw);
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
  return raw;
}

// Writes back only what changed: the game doc (as one JSON string) and any
// user profiles whose serialized form differs, plus ctx.deletedUsers cleanup.
async function persistWorld(rawBefore, ctx) {
  const db = game.getDb();
  const doc = Object.assign({}, db); delete doc.users; delete doc.sessions;
  const raw = JSON.stringify(doc);
  if (raw !== rawBefore) await stateRef().set(raw);

  const writes = {};
  for (const u of Object.values(db.users || {})) {
    const pj = profileJSON(u);
    if (userHash.get(u.id) === pj) continue;
    userHash.set(u.id, pj);
    writes[u.id] = userNode(u);
  }
  if (Object.keys(writes).length) await usersRef().update(writes);

  for (const d of (ctx.deletedUsers || [])) {
    userHash.delete(d.uid);
    try { await usersRef().child(d.uid).remove(); } catch (e) {}
    try { if (d.lower) await rtdb().ref('usernames').child(d.lower).remove(); } catch (e) {}
    try { await presenceRef().child(d.uid).remove(); } catch (e) {}
    try { await auth().deleteUser(d.uid); } catch (e) {}
  }
}

// Runs fn(ctx) with the world loaded, events ticked, and all diffs persisted.
// fn returns the captured reply (see lib/http.js send()).
async function withState(fn) {
  await acquireLock();
  const ctx = { deletedUsers: [] };
  try {
    const raw = await loadWorld();
    game.tickAll();
    let reply, fnErr = null;
    try { reply = await fn(ctx); } catch (e) { fnErr = e; }
    try { await persistWorld(raw, ctx); }
    catch (e) { if (!fnErr) throw e; console.error('persist failed:', e); }
    if (fnErr) throw fnErr;
    return reply;
  } finally {
    await releaseLock();
  }
}

// Unlocked, cached read of the game doc for hot read-only paths.
async function getDoc() {
  if (docCache.obj && Date.now() - docCache.t < DOC_TTL) return docCache.obj;
  const raw = (await stateRef().get()).val() || '';
  const obj = parseDoc(raw);
  if (!Object.keys(obj.robots || {}).length) { await withState(async () => {}); return getDoc(); } // first boot: seed under lock
  docCache = { t: Date.now(), obj };
  return obj;
}

exports.withState = withState;
exports.publicData = async () => game.publicData(await getDoc());
exports.robotImage = async id => {
  const rb = (await getDoc()).robots[id];
  if (!rb || !rb.image) return null;
  const mm = String(rb.image).match(/^data:(.+?);base64,(.*)$/);
  if (!mm) return null;
  return { type: mm[1], raw: Buffer.from(mm[2], 'base64') };
};
