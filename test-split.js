'use strict';
// Offline checks for the step 4 helper scripts (scripts/data-split.js and the
// --file modes of split-preview / unsplit-gamestate). No Firebase at all.
const fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process');
const { splitDoc, unsplitDoc } = require('./scripts/data-split');
let pass = 0, fail = 0;
const ok = (name, c, info) => { if (c) pass++; else { fail++; console.log('FAIL', name, info === undefined ? '' : JSON.stringify(info)); } };

const doc = { season: 3, seq: 9, events: { a: { status: 'live', n: 1 }, b: { status: 'complete', n: 2 }, c: { status: 'cancelled', n: 3 }, d: { status: 'upcoming' } },
  history: Array.from({ length: 50 }, (_, i) => ({ i })), users: { u: 1 }, sessions: { s: 1 } };
const { hot, cold } = splitDoc(doc);
const H = JSON.parse(hot);
ok('hot keeps live + upcoming events', Object.keys(H.events).sort().join() === 'a,d', Object.keys(H.events));
ok('hot drops history, users, sessions', H.history === undefined && H.users === undefined && H.sessions === undefined);
ok('cold has finished events + history', Object.keys(cold.events).sort().join() === 'b,c' && JSON.parse(cold.history).length === 50);

const back = JSON.parse(unsplitDoc(hot, cold).raw);
ok('round trip restores every event', Object.keys(back.events).sort().join() === 'a,b,c,d' && back.events.b.n === 2);
ok('round trip restores history in order', back.history.length === 50 && back.history[49].i === 49);
const later = JSON.parse(hot); later.history = [{ i: 'new' }]; later.events.b = { status: 'complete', n: 99 };
const merged = JSON.parse(unsplitDoc(JSON.stringify(later), cold).raw);
ok('history written after a code rollback is kept, after the old rows', merged.history.length === 51 && merged.history[50].i === 'new');
ok('an event in both places keeps the hot copy', merged.events.b.n === 99);
let threw = false; try { unsplitDoc('{not json', cold); } catch (e) { threw = true; }
ok('refuses a corrupt /gamestate', threw);

// the CLI file modes
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'split-'));
const exp = path.join(dir, 'export.json');
fs.writeFileSync(exp, JSON.stringify({ gamestate: JSON.stringify(doc), meta: { rev: 4, wrev: 7 } }));
const prev = cp.execFileSync(process.execPath, ['scripts/split-preview.js', exp], { encoding: 'utf8' });
ok('preview reports the moved rows', /history rows moved:\s+50/.test(prev) && /events moved \/ kept:\s+2 \/ 2/.test(prev), prev);
const after = path.join(dir, 'after.json');
fs.writeFileSync(after, JSON.stringify({ gamestate: hot, cold, meta: { rev: 5, wrev: 8, crev: 1 } }));
const out = path.join(dir, 'restored.json');
cp.execFileSync(process.execPath, ['scripts/unsplit-gamestate.js', '--file', after, '--out', out], { encoding: 'utf8' });
const R = JSON.parse(fs.readFileSync(out, 'utf8'));
ok('restored export has no /cold, and crev keeps counting up', R.cold === undefined && R.meta.crev === 2, R.meta);
ok('restored export bumps rev and wrev', R.meta.rev === 6 && R.meta.wrev === 9, R.meta);
ok('restored export has the full doc back', Object.keys(JSON.parse(R.gamestate).events).length === 4 && JSON.parse(R.gamestate).history.length === 50);
fs.rmSync(dir, { recursive: true, force: true });

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
