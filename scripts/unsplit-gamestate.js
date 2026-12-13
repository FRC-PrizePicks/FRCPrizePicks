#!/usr/bin/env node
'use strict';
// Step 4 ROLLBACK: folds /cold (history + finished events) back into
// /gamestate so code from before the split can see them again.
//
// Offline (safe, no Firebase): rebuild a restored export from a backup file
//   node scripts/unsplit-gamestate.js --file export.json --out restored.json
//
// Live (writes the REAL database). Only after a fresh JSON backup, and only
// AFTER the old code is deployed again (otherwise the new code re-splits on
// its next write). Dry run by default; --apply actually writes:
//   FIREBASE_PROJECT_ID=... FIREBASE_CLIENT_EMAIL=... FIREBASE_PRIVATE_KEY=... \
//   FIREBASE_DATABASE_URL=... node scripts/unsplit-gamestate.js [--apply]
//
// Live mode takes the same /locks/gamestate lock the server uses, so no game
// write can land in between, and writes everything in one atomic update.
const crypto = require('crypto');
const { unsplitDoc, readExport, kb } = require('./data-split');

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a.startsWith('--')) args[a.slice(2)] = process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[++i] : true;
}

function report(r, hotLen) {
  console.log('/gamestate now:       ' + kb(hotLen));
  console.log('/gamestate restored:  ' + kb(r.raw.length));
  console.log('history rows:         ' + r.historyLen);
  console.log('events folded back:   ' + r.eventsAdded);
}

async function offline() {
  const all = readExport(args.file);
  if (!all.cold) { console.log('no /cold in this export, nothing to undo'); return; }
  const r = unsplitDoc(all.gamestate, all.cold);
  report(r, String(all.gamestate || '').length);
  if (!args.out) { console.log('(no --out given, nothing written)'); return; }
  const out = Object.assign({}, all, { gamestate: r.raw });
  delete out.cold;
  out.meta = Object.assign({}, all.meta || {});
  out.meta.crev = (+out.meta.crev || 0) + 1;
  out.meta.cgen = 'restored-' + crypto.randomBytes(8).toString('hex'); // new id: warm servers drop any cached /cold
  out.meta.rev = (+out.meta.rev || 0) + 1;
  out.meta.wrev = (+out.meta.wrev || 0) + 1;
  require('fs').writeFileSync(args.out, JSON.stringify(out));
  console.log('wrote ' + args.out + ' (import it in the Firebase console to restore)');
}

async function live() {
  const db = require('../lib/firebase').db();
  const HOLDER = 'unsplit-' + crypto.randomBytes(6).toString('hex');
  const lock = db.ref('locks/gamestate');
  const res = await lock.transaction(cur => {
    const t = Date.now();
    if (cur && cur.expires > t) return undefined; // someone is mid-write: try again in a moment
    return { holder: HOLDER, expires: t + 30000 };
  });
  if (!res.committed) { console.error('the game lock is held right now, try again in a few seconds'); process.exit(2); }
  try {
    const [gs, cold, meta] = await Promise.all([db.ref('gamestate').get(), db.ref('cold').get(), db.ref('meta').get()]);
    const c = cold.val();
    if (!c) { console.log('no /cold in the database, nothing to undo'); return; }
    const m = meta.val() || {};
    const r = unsplitDoc(gs.val() || '', c);
    report(r, String(gs.val() || '').length);
    if (!args.apply) { console.log('DRY RUN: nothing written. Add --apply to write it.'); return; }
    const still = (await lock.get()).val();
    if (!still || still.holder !== HOLDER) throw new Error('lost the lock, nothing written');
    await db.ref().update({
      gamestate: r.raw,
      cold: null,
      'meta/crev': (+m.crev || 0) + 1,
      'meta/cgen': 'unsplit-' + crypto.randomBytes(8).toString('hex'), // new id: warm servers drop any cached /cold
      'meta/rev': (+m.rev || 0) + 1,
      'meta/wrev': (+m.wrev || 0) + 1
    });
    console.log('done: /cold folded back into /gamestate');
  } finally {
    await lock.transaction(cur => (cur && cur.holder === HOLDER ? null : undefined)).catch(() => {});
  }
}

(args.file ? offline() : live()).then(() => process.exit(0), e => { console.error(e.message || e); process.exit(1); });
