#!/usr/bin/env node
'use strict';
// Lists (and optionally removes) accounts created by scripts/loadtest.js
// --signup runs. Those runs hit the SHARED prod Firebase project, so the
// accounts live in prod Auth + RTDB.
//
// IMPORTANT: every signup's Firebase Auth email is `<username>@fpp.invalid`
// (lib/validate.js emailFor) — real users included — so the email domain
// CANNOT identify load-test accounts. The only reliable markers are:
//   - username matches /^lt[0-9a-z]{6,}\d{1,3}$/  ('lt' + base36 epoch + index)
//   - profile email is empty (loadtest sends no email field)
//   - Auth account creationTimestamp inside the load-test windows
// This script therefore lists CANDIDATES with full detail and deletes
// NOTHING unless you pass --apply after reviewing the dry-run output.
//
// Usage:
//   FIREBASE_PROJECT_ID=.. FIREBASE_CLIENT_EMAIL=.. FIREBASE_PRIVATE_KEY=.. \
//   FIREBASE_DATABASE_URL=.. node scripts/cleanup-loadtest-accounts.js          # dry run
//   ... same env ... node scripts/cleanup-loadtest-accounts.js --apply          # delete listed accounts
//
// Env note: `vercel env pull` redacts secret values, so pull creds from the
// Firebase console (Project settings -> Service accounts) or your own env.

const admin = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getDatabase } = require('firebase-admin/database');

const APPLY = process.argv.includes('--apply');
const USERNAME_RE = /^lt[0-9a-z]{6,}\d{1,3}$/;

const { initializeApp, cert } = admin;
const privateKey = String(process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n');
initializeApp({
  credential: cert({
    projectId: process.env.FIREBASE_PROJECT_ID,
    clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
    privateKey
  }),
  databaseURL: process.env.FIREBASE_DATABASE_URL
});
const auth = getAuth();
const db = getDatabase();

const clone = v => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

async function main() {
  // 1. Auth users — page through listUsers, keep @fpp.invalid + lt* candidates
  const candidates = [];
  let pageToken;
  do {
    const res = await auth.listUsers(1000, pageToken);
    for (const u of res.users) {
      const name = (u.displayName || '').toLowerCase();
      const email = (u.email || '').toLowerCase();
      if (email.endsWith('@fpp.invalid') && USERNAME_RE.test(name)) {
        candidates.push({ uid: u.uid, username: u.displayName, email: u.email, createdAt: u.metadata.creationTime });
      }
    }
    pageToken = res.pageToken;
  } while (pageToken);

  // 2. /users nodes + /usernames index + /presence
  const usersSnap = await db.ref('users').get();
  const users = usersSnap.val() || {};
  const usernames = (await db.ref('usernames').get()).val() || {};
  const presence = (await db.ref('presence').get()).val() || {};
  const usernameToUid = {};
  for (const [lower, uid] of Object.entries(usernames)) usernameToUid[uid] = lower;

  // 3. game doc references
  const docSnap = await db.ref('gamestate').get();
  const doc = docSnap.exists() ? JSON.parse(docSnap.val()) : null;

  const rows = [];
  for (const c of candidates) {
    const node = users[c.uid] || null;
    const uname = node && node.username ? node.username : c.username;
    const lower = String(uname || '').toLowerCase();
    const refs = { authUser: true, rtdbUser: !!node, usernameIndex: usernameToUid[c.uid] || null, presence: !!presence[c.uid] };
    if (doc) {
      refs.points = Object.values(doc.points || {}).reduce((n, p) => n + (p[c.uid] ? 1 : 0), 0);
      refs.history = (doc.history || []).filter(h => h.uid === c.uid || (h.mates || []).includes(c.uid) || (h.opps || []).includes(c.uid)).length;
      refs.eventEntries = Object.values(doc.events || {}).filter(e => (e.entries || []).some(x => x.uid === c.uid)).map(e => e.id);
      refs.friends = Object.values(doc.users || {}).filter(u => (u.friends || []).includes(c.uid)).length;
      refs.inLeaderboard = Object.values(doc.users || {}).some(u => u.division === (node && node.division) && (doc.points[doc.season && doc.season.id] || {})[c.uid] !== undefined);
    }
    rows.push({ ...c, profile: node ? { username: node.username, division: node.division, email: node.email || '', test: !!node.test, tokens: node.tokens } : null, refs });
  }

  // also flag /users nodes whose Auth user is gone or that match the pattern
  // but weren't in Auth candidates (orphans)
  const orphans = Object.entries(users)
    .filter(([uid, n]) => n && USERNAME_RE.test(String(n.username || '').toLowerCase()) && !candidates.some(c => c.uid === uid))
    .map(([uid, n]) => ({ uid, username: n.username, note: 'in /users but no matching Auth candidate' }));

  console.log(`\n=== ${rows.length} candidate account(s), ${orphans.length} orphan node(s) ===\n`);
  for (const r of rows) {
    console.log(`${r.username}  uid=${r.uid}  created=${r.createdAt}`);
    console.log(`  profile: ${JSON.stringify(r.profile)}`);
    console.log(`  refs: ${JSON.stringify(r.refs)}`);
  }
  for (const o of orphans) console.log(`ORPHAN ${o.username} uid=${o.uid} — ${o.note}`);

  if (!rows.length && !orphans.length) { console.log('nothing to clean'); return; }
  if (!APPLY) { console.log('\nDry run only — re-run with --apply to delete the listed accounts.'); return; }

  // 4. apply: Auth user + /users + /usernames + /presence. Game-doc refs are
  // reported above; removing them requires the locked game path (mod purge
  // only covers test:true accounts), so they are left for manual review.
  let deleted = 0, failed = 0;
  for (const r of rows) {
    try {
      const lower = usernameToUid[r.uid] || String(r.username).toLowerCase();
      const updates = {};
      updates['users/' + r.uid] = null;
      updates['usernames/' + lower] = null;
      updates['presence/' + r.uid] = null;
      await db.ref().update(updates);
      try { await auth.deleteUser(r.uid); } catch (e) { if (e.code !== 'auth/user-not-found') throw e; }
      deleted++;
      console.log(`deleted ${r.username} (${r.uid})`);
    } catch (e) {
      failed++;
      console.log(`FAILED ${r.username} (${r.uid}): ${e.message}`);
    }
  }
  console.log(`\n${deleted} deleted, ${failed} failed. Game-doc references (points/history/entries/friends) were NOT touched — review the refs above.`);
}

main().then(() => process.exit(0)).catch(e => { console.error(e); process.exit(1); });
