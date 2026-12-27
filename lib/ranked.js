'use strict';
// Ranked 2v2 / 3v3: parties, the matchmaking queue, Elo and coin payouts.
//
// Every queued player is in a party (a solo player is a party of one), so the
// matchmaker only ever places whole parties. Parties live in the game doc at
// db.ranked.parties. A match that forms becomes a one-match event of type
// 'ranked', which lets it reuse the live match engine (phases, /live strategy
// and climb writes, scoring) in game.js unchanged. Finished ranked events are
// dropped after KEEP_MS: the lasting record is on each profile (user.ranked).
const { HttpErr, need } = require('./http');

const MODES = { '2v2': 2, '3v3': 3 };
const START_ELO = 1000, K = 32;
const AWAY_MS = 30000;        // not seen for this long: skipped by the matchmaker until they return
const DROP_MS = 10 * 60000;   // a whole party gone for this long is removed
const INVITE_MS = 5 * 60000;
const KEEP_MS = 10 * 60000;   // finished matches stay viewable this long
const TOP = 25;

// Off unless RANKED=1. Previews share the live database, and code from before
// this feature would run a ranked match as a normal event (200 tokens a win,
// then alliance selection). So matches may only be created once every production
// instance knows the type: deploy first, then set the switch. While off, no
// match is created, but existing ones still finish and get cleaned up.
const enabled = () => process.env.RANKED === '1';

// ---------- pure rules ----------
const expected = (mine, theirs) => 1 / (1 + Math.pow(10, (theirs - mine) / 400));
// Elo change and coins for one side. score: 1 win, 0.5 tie, 0 loss.
// Coins are paid for wins only: 40 for an even match, toward 30 when heavily
// favoured and toward 50 for an upset.
function outcome(mine, theirs, score) {
  const e = expected(mine, theirs);
  let delta = Math.round(K * (score - e));
  if (score === 1) delta = Math.max(1, delta);
  if (score === 0) delta = Math.min(-1, delta);
  return { delta, coins: score === 1 ? Math.round(50 - 20 * e) : 0 };
}
// How far from the longest-waiting party's Elo others may be: 100, growing by
// 10 per second, and no limit after a minute so a small queue always resolves.
const spread = waited => (waited >= 60000 ? Infinity : 100 + waited / 100);

// Finds two teams of `size` made of whole parties, or null.
// parties: [{ id, size, elo, waited }]. The longest-waiting party that can be
// placed goes first; among its options the most even match wins.
function findMatch(parties, size) {
  const list = parties.filter(p => p.size <= size).sort((a, b) => b.waited - a.waited);
  for (const anchor of list) {
    const max = spread(anchor.waited), dist = p => Math.abs(p.elo - anchor.elo);
    const near = list.filter(p => p !== anchor && dist(p) <= max).sort((a, b) => dist(a) - dist(b) || b.waited - a.waited);
    // the closest few of each size are enough for any split, and keep the search tiny
    const cand = [1, 2, 3].flatMap(n => near.filter(p => p.size === n).slice(0, n === 1 ? 2 * size - 1 : 2));
    let best = null;
    const sum = t => t.reduce((s, p) => s + p.elo * p.size, 0) / size;
    (function place(i, A, B, a, b) {
      if (a === size && b === size) {
        const gap = Math.abs(sum(A) - sum(B));
        if (!best || gap < best.gap) best = { gap, teams: [A, B] };
        return;
      }
      if (i >= cand.length) return;
      const p = cand[i];
      if (a + p.size <= size) place(i + 1, A.concat(p), B, a + p.size, b);
      if (b + p.size <= size) place(i + 1, A, B.concat(p), a, b + p.size);
      place(i + 1, A, B, a, b);
    })(0, [anchor], [], anchor.size, 0);
    if (best) return best.teams;
  }
  return null;
}

// ---------- state ----------
// g: { db(), now(), id(), newMatch(ev, o), scale }
function create(g) {
  const user = uid => g.db().users[uid];
  const parties = () => (g.db().ranked && g.db().ranked.parties) || {};
  const list = () => Object.values(parties());
  const partyOf = uid => list().find(p => p.members.some(m => m.uid === uid)) || null;
  const matchOf = uid => Object.values(g.db().events).find(e => e.type === 'ranked' && e.status === 'quals' && !e.quals[0].final && e.entries.some(x => x.uid === uid)) || null;
  const stats = (u, mode) => Object.assign({ elo: START_ELO, w: 0, t: 0, l: 0 }, ((u && u.ranked) || {})[mode]);
  const elo = (uid, mode) => stats(user(uid), mode).elo;
  const avg = (uids, mode) => uids.reduce((s, u) => s + elo(u, mode), 0) / uids.length;
  const seen = uid => (user(uid) || {}).lastSeen || 0;
  const liveInvites = (p, t) => p.invites.filter(i => t - i.at < INVITE_MS);
  const drop = p => { delete parties()[p.id]; };

  function make(uid, robotId, mode) {
    const db = g.db();
    db.ranked = db.ranked || {}; db.ranked.parties = db.ranked.parties || {};
    const p = { id: g.id(), mode, leader: uid, members: [{ uid, robotId }], invites: [], queuedAt: null };
    return (db.ranked.parties[p.id] = p);
  }
  function leave(uid) {
    const p = partyOf(uid); if (!p) return;
    p.members = p.members.filter(m => m.uid !== uid); p.queuedAt = null;
    if (!p.members.length) return drop(p);
    if (p.leader === uid) p.leader = p.members[0].uid;
  }

  function nextTeams(mode, t) {
    const ready = list().filter(p => p.queuedAt && p.mode === mode && p.members.every(m => user(m.uid) && t - seen(m.uid) < AWAY_MS))
      .map(p => ({ id: p.id, size: p.members.length, elo: avg(p.members.map(m => m.uid), mode), waited: (t - p.queuedAt) * g.scale }));
    return findMatch(ready, MODES[mode]);
  }
  function startMatch(mode, teams) {
    const db = g.db(), t = g.now();
    if (Math.random() < 0.5) teams.reverse(); // waiting longest must not always mean red
    const picked = teams.map(team => team.flatMap(p => parties()[p.id].members));
    const [red, blue] = picked.map(ms => ms.map(m => m.uid));
    const ev = { id: g.id(), name: 'Ranked ' + mode, type: 'ranked', mode, division: 'Ranked', seasonId: db.season.id, startAt: t, status: 'quals',
      maxTeams: MODES[mode] * 2, qualRounds: 1, thirdRound: false, entries: picked.flat().map(m => ({ uid: m.uid, robotId: m.robotId })), cur: 0 };
    const elos = {}; [...red, ...blue].forEach(u => { elos[u] = elo(u, mode); });
    ev.quals = [g.newMatch(ev, { label: 'Ranked ' + mode, kind: 'ranked', red, blue, t0: t, phase: 'queue', elos, avg: { red: Math.round(avg(red, mode)), blue: Math.round(avg(blue, mode)) } })];
    db.events[ev.id] = ev;
    // premade parties stay together for the next game; solo ones are done
    for (const p of teams.flat()) { const q = parties()[p.id]; if (q.members.length > 1) q.queuedAt = null; else drop(q); }
  }

  // What the next tick should remove: matches past KEEP_MS, and parties that
  // are abandoned or hold a deleted account.
  const expired = t => Object.values(g.db().events).filter(ev => ev.type === 'ranked' && ev.status !== 'quals' && t - (ev.endedAt || 0) > KEEP_MS);
  const gone = m => !user(m.uid);
  const dead = (p, t) => p.members.some(gone) || p.members.every(m => t - seen(m.uid) > DROP_MS);
  // Read-only polls run a tick only when this says so, so it must cover
  // everything tick() does, cleanup included.
  const due = () => {
    const t = g.now();
    return expired(t).length > 0 || list().some(p => dead(p, t)) || (enabled() && Object.keys(MODES).some(mode => !!nextTeams(mode, t)));
  };
  function tick() {
    const t = g.now();
    for (const ev of expired(t)) delete g.db().events[ev.id];
    for (const p of list()) {
      if (!dead(p, t)) continue;
      p.members.filter(gone).forEach(m => leave(m.uid));
      if (p.members.every(m => t - seen(m.uid) > DROP_MS)) drop(p);
    }
    if (enabled()) for (const mode in MODES) for (let teams; (teams = nextTeams(mode, t));) startMatch(mode, teams);
  }

  // Applies Elo, record and coins for a scored match; returns { uid: { elo, delta, coins } }.
  // Profiles are replaced, never edited in place: user.ranked is shared with
  // the revision-gated /users cache (see userio.js normUser).
  function settle(ev, m, winner) {
    const out = {};
    for (const [side, other] of [['red', 'blue'], ['blue', 'red']]) {
      const score = winner === 'tie' ? 0.5 : winner === side ? 1 : 0, o = outcome(m.avg[side], m.avg[other], score);
      for (const uid of m[side]) {
        const u = user(uid); if (!u) continue;
        const s = stats(u, ev.mode), next = Math.max(0, s.elo + o.delta), res = score === 1 ? 'w' : score === 0 ? 'l' : 't';
        u.ranked = Object.assign({}, u.ranked, { [ev.mode]: Object.assign({}, s, { elo: next, [res]: s[res] + 1 }) });
        u.tokens += o.coins;
        out[uid] = { elo: next, delta: next - s.elo, coins: o.coins };
      }
    }
    return out;
  }

  // ---------- views ----------
  const invitesFor = uid => { const t = g.now(); return list().filter(p => liveInvites(p, t).some(i => i.uid === uid)); };
  // small enough to ride along on every /api/me
  function status(uid) {
    const p = partyOf(uid), ev = matchOf(uid);
    return { queued: !!(p && p.queuedAt), match: ev ? ev.id : null, invites: invitesFor(uid).length };
  }
  const profile = u => Object.fromEntries(Object.keys(MODES).map(mode => [mode, stats(u, mode)]));
  function view(uid) {
    const db = g.db(), t = g.now(), p = partyOf(uid), name = u => (user(u) || {}).username || '?';
    const member = m => { const rb = db.robots[m.robotId]; return { uid: m.uid, username: name(m.uid), leader: p.leader === m.uid, active: t - seen(m.uid) < AWAY_MS, robot: rb ? { id: rb.id, number: rb.number, rank: rb.rank } : null, elo: elo(m.uid, p.mode) }; };
    const queue = {}, top = {};
    for (const mode in MODES) {
      queue[mode] = list().filter(q => q.queuedAt && q.mode === mode).reduce((n, q) => n + q.members.length, 0);
      top[mode] = Object.values(db.users).filter(u => u.ranked && u.ranked[mode]).map(u => Object.assign({ uid: u.id, username: u.username }, stats(u, mode)))
        .sort((a, b) => b.elo - a.elo || b.w - a.w || a.username.localeCompare(b.username)).map((r, i) => Object.assign(r, { rank: i + 1 })).filter(r => r.rank <= TOP || r.uid === uid);
    }
    return { now: t, status: status(uid), stats: profile(user(uid)), queue, top,
      party: p && { id: p.id, mode: p.mode, queuedAt: p.queuedAt, leader: p.leader === uid, members: p.members.map(member), invited: liveInvites(p, t).map(i => name(i.uid)) },
      invites: invitesFor(uid).map(q => ({ id: q.id, mode: q.mode, from: name(q.leader), members: q.members.map(m => name(m.uid)) })) };
  }

  // ---------- player actions (POST /api/ranked/{act}) ----------
  function act(name, u, B, byName) {
    if (!enabled()) throw new HttpErr(403, 'Ranked isn\'t open yet');
    if (u.test) throw new HttpErr(403, 'Test accounts can\'t play ranked');
    const t = g.now(), p = partyOf(u.id);
    const robot = () => { const r = String(B.robotId || ''); need(u.inventory.includes(r), 'Pick a robot you own'); return r; };
    const mode = () => { need(Object.prototype.hasOwnProperty.call(MODES, B.mode), 'Pick 2v2 or 3v3'); return B.mode; };
    const free = () => need(!matchOf(u.id), 'Finish your current ranked match first');
    const lead = () => need(!p || p.leader === u.id, 'Only the party leader can do that');
    if (name === 'queue') {
      free(); lead();
      const md = mode(), rb = robot();
      need(!p || p.members.length <= MODES[md], 'Your party is too big for ' + md);
      if (p) for (const m of p.members) need(!matchOf(m.uid), (user(m.uid) || {}).username + ' is still in a ranked match');
      need(!p || !p.queuedAt, 'You are already in the queue');
      const q = p || make(u.id, rb, md);
      q.members.find(m => m.uid === u.id).robotId = rb;
      q.mode = md; q.invites = []; q.queuedAt = t;
    } else if (name === 'unqueue') {
      need(p && p.queuedAt, 'You are not in the queue');
      p.queuedAt = null;
      if (p.members.length === 1) drop(p);
    } else if (name === 'robot') {
      need(p, 'You are not in a party'); need(!p.queuedAt, 'Leave the queue to change robots');
      p.members.find(m => m.uid === u.id).robotId = robot();
    } else if (name === 'invite') {
      free(); lead();
      need(!p || !p.queuedAt, 'Leave the queue to invite players');
      const x = byName(B.username || '');
      need(x && x.id !== u.id && !x.test, 'No such player');
      need(!p || !p.members.some(m => m.uid === x.id), x.username + ' is already in your party');
      const inv = p ? liveInvites(p, t).filter(i => i.uid !== x.id) : [];
      need((p ? p.members.length : 1) + inv.length < 3, 'A party can have at most 3 players');
      const q = p || make(u.id, robot(), mode());
      q.invites = inv.concat({ uid: x.id, at: t });
    } else if (name === 'respond') {
      const q = parties()[String(B.partyId)];
      need(q && liveInvites(q, t).some(i => i.uid === u.id), 'That invite has expired');
      if (B.accept) {
        free();
        const rb = robot();
        need(!q.queuedAt && q.members.length < 3, 'That party is no longer open');
        leave(u.id);
        q.members.push({ uid: u.id, robotId: rb });
        if (q.members.length > MODES[q.mode]) q.mode = '3v3';
      }
      q.invites = q.invites.filter(i => i.uid !== u.id);
    } else if (name === 'leave') {
      need(p, 'You are not in a party'); leave(u.id);
    } else throw new HttpErr(404, 'Not found');
    return view(u.id);
  }

  return { due, tick, settle, status, profile, view, act };
}

module.exports = { create, enabled, findMatch, outcome, expected, spread, MODES, START_ELO };
