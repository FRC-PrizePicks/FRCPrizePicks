'use strict';
// Scale test: how the server behaves when many players poll and act at once.
// In-memory fake Firebase only (test-harness.js): never touches a real
// database, and it is NOT a substitute for a real load test. Not part of the app.
const { store, stats, st, game, call, ok, done, sleep, D, doc, setMatchClock, setupEvent } = require('./test-harness');

(async () => {
  const { alice, others, eid } = await setupEvent();
  const players = [alice, ...others];

  // ---- step 2: no pile-up when a phase ends ----
  await setMatchClock(eid, D.q + 500); // the queue just ended: a tick is due
  let lt = stats.lockTx;
  const polls = await Promise.all(Array.from({ length: 44 }, (_, i) => call('GET', `/api/events/${eid}`, null, players[i % players.length])));
  ok('44 polls at the phase boundary all succeed', polls.every(r => r.code === 200), polls.map(r => r.code));
  ok('every poll shows the new phase', polls.every(r => r.json.current.phase === 'auto'), [...new Set(polls.map(r => r.json.current.phase))]);
  ok('only one of them ran the locked tick', stats.lockTx - lt <= 2, stats.lockTx - lt); // one acquire + one release
  ok('the tick was persisted', doc().events[eid].quals[0].phase === 'auto', doc().events[eid].quals[0].phase);

  // lock held elsewhere (a long write on another instance): polls must not wait for it
  store.locks = { gamestate: { holder: 'someone-else', expires: Date.now() + 30000 } };
  await setMatchClock(eid, D.q + D.a + 500); // auto just ended
  const t0 = Date.now();
  const busy = await Promise.all(Array.from({ length: 44 }, (_, i) => call('GET', `/api/events/${eid}`, null, players[i % players.length])));
  const took = Date.now() - t0;
  ok('polls succeed while the lock is held elsewhere', busy.every(r => r.code === 200), busy.map(r => r.code));
  ok('...and show the projected phase', busy.every(r => r.json.current.phase === 'teleop'), [...new Set(busy.map(r => r.json.current.phase))]);
  ok('...without waiting on the lock', took < 1500, took);
  delete store.locks;
  await sleep(300);
  const after = await call('GET', `/api/events/${eid}`, null, alice);
  ok('the next ticker catches the world up once the lock frees', after.code === 200 && doc().events[eid].quals[0].phase === 'teleop', doc().events[eid].quals[0].phase);

  // ---- step 3: fewer round trips while holding the lock ----
  // a locked write with the doc changed by someone else (cache cold for /gamestate)
  store.meta.rev++; store.meta.wrev++; // pretend another instance wrote the doc
  const g0 = Object.assign({}, stats.gets);
  const w = await st.withState(async () => ({ code: 200, obj: {} }), 'test write');
  const d = k => (stats.gets[k] || 0) - (g0[k] || 0);
  ok('locked cycle ok', w.code === 200);
  ok('locked load reads /meta twice, not 3-4 times', d('meta') === 2, d('meta'));
  ok('locked load downloads the doc once', d('gamestate') === 1, d('gamestate'));
  const g1 = Object.assign({}, stats.gets);
  await st.withState(async () => ({ code: 200, obj: {} }), 'test write 2');
  ok('warm locked load skips the doc download', (stats.gets.gamestate || 0) - (g1.gamestate || 0) === 0, (stats.gets.gamestate || 0) - (g1.gamestate || 0));

  // lock contention: a waiting request gets the lock soon after it frees
  store.locks = { gamestate: { holder: 'someone-else', expires: Date.now() + 30000 } };
  setTimeout(() => { delete store.locks; }, 300);
  const tw = Date.now();
  await st.withState(async () => ({ code: 200, obj: {} }), 'waiter');
  ok('waiting request picks the lock up within ~100ms of it freeing', Date.now() - tw < 450, Date.now() - tw);

  // lock-wait budget counts from when a request was queued: requests stacked on
  // one instance must all give up together (~9 s), not one LOCK_WAIT after another
  store.locks = { gamestate: { holder: 'someone-else', expires: Date.now() + 40000 } };
  const ts = Date.now();
  const stacked = await Promise.all(Array.from({ length: 4 }, () => st.withState(async () => ({ code: 200, obj: {} }), 'stacked').then(() => ({ code: 200, ms: Date.now() - ts }), e => ({ code: e.code, ms: Date.now() - ts }))));
  ok('queued requests behind a busy lock all answer 503', stacked.every(r => r.code === 503), stacked);
  ok('...together at the lock-wait limit, not one wait after another', Math.max(...stacked.map(r => r.ms)) < 11500, stacked.map(r => r.ms));
  delete store.locks;

  // requests whose budget expired while queued must not each pay a lock
  // round trip: after the first waiter gives up, the rest issue NO transactions
  store.locks = { gamestate: { holder: 'someone-else', expires: Date.now() + 40000 } };
  let txAtFirst = null;
  const first = st.withState(async () => ({ code: 200, obj: {} }), 'first').catch(() => { txAtFirst = stats.lockTx; });
  const rest = Array.from({ length: 6 }, () => st.withState(async () => ({ code: 200, obj: {} }), 'expired').catch(e => e.code));
  const codes = await Promise.all([first, ...rest]);
  ok('expired waiters answer 503', codes.slice(1).every(c => c === 503), codes);
  ok('...without issuing any lock transaction', txAtFirst != null && stats.lockTx === txAtFirst, [txAtFirst, stats.lockTx]);
  delete store.locks;

  // ---- step 4: history + finished events live outside /gamestate ----
  // Build a pre-split doc: a finished event, a cancelled one and some history
  // sitting inside /gamestate, as the live database has them today.
  const pre = doc(), liveEv = pre.events[eid];
  const old = JSON.parse(JSON.stringify(liveEv)); old.id = '9001'; old.name = 'Old Event'; old.status = 'complete';
  const can = JSON.parse(JSON.stringify(liveEv)); can.id = '9002'; can.name = 'Cancelled Event'; can.status = 'cancelled'; can.quals = null;
  pre.events['9001'] = old; pre.events['9002'] = can;
  pre.history = Array.from({ length: 300 }, (_, i) => ({ uid: alice, robotId: liveEv.entries[0].robotId, eid: '9001', mid: 'm' + i, kind: 'qual', res: 'W', mates: [], opps: [], season: 1, at: i }));
  store.gamestate = JSON.stringify(pre); store.meta.rev++; store.meta.wrev++;
  delete store.cold; store.meta.crev = 0;
  const preSize = store.gamestate.length;
  await sleep(350);
  // switch OFF (the default, e.g. a preview): writes leave the doc whole
  delete process.env.COLD_SPLIT;
  const nOff = stats.rootUpdates.length;
  await call('POST', '/api/mod/tokens', { username: 'Alice', amount: 1 }, alice);
  const offDoc = doc();
  ok('switch off: no split, history stays in /gamestate', Array.isArray(offDoc.history) && offDoc.history.length === 300 && !!offDoc.events['9001'], offDoc.history && offDoc.history.length);
  ok('switch off: nothing written under /cold', !store.cold && !stats.rootUpdates.slice(nOff).some(u => Object.keys(u).some(k => k.startsWith('cold') || k === 'meta/crev')));
  await sleep(350);
  // switch ON: the first locked write migrates
  process.env.COLD_SPLIT = '1';
  await call('POST', '/api/mod/tokens', { username: 'Alice', amount: 1 }, alice);
  const hot = doc();
  ok('migration: finished events left /gamestate', !hot.events['9001'] && !hot.events['9002'] && !!hot.events[eid], Object.keys(hot.events));
  ok('migration: history left /gamestate', hot.history === undefined, hot.history && hot.history.length);
  ok('migration: cold parts written', store.cold && typeof store.cold.history === 'string' && JSON.parse(store.cold.history).length === 300 && typeof store.cold.events['9001'] === 'string', store.cold && Object.keys(store.cold));
  ok('migration: one atomic update', stats.rootUpdates.some(u => u['gamestate'] !== undefined && u['cold/history'] !== undefined && u['cold/events/9001'] !== undefined && u['meta/crev'] === 1));
  ok('hot doc is smaller', store.gamestate.length < preSize / 2, [store.gamestate.length, preSize]);
  await sleep(350);
  const oldView = await call('GET', '/api/events/9001', null, alice);
  ok('finished event still readable (unlocked read)', oldView.code === 200 && oldView.json.name === 'Old Event' && oldView.json.status === 'complete', oldView.code);
  const list = await call('GET', '/api/events?division=' + oldView.json.division, null, alice);
  ok('event list still includes the finished event', list.json.some(e => e.id === '9001'), list.json.map(e => e.id));
  const prof = await call('GET', '/api/users/Alice', null, alice);
  ok('history still visible on the profile', prof.code === 200 && JSON.stringify(prof.json).includes('Old Event'), prof.code);

  // a phase tick on the live event must not re-upload cold parts
  const nUpd = stats.rootUpdates.length;
  await setMatchClock(eid, D.q + D.a + D.t + 500); // teleop just ended
  await call('GET', `/api/events/${eid}`, null, alice);
  const tickUpd = stats.rootUpdates.slice(nUpd).find(u => u['gamestate'] !== undefined);
  ok('phase tick writes the hot doc only', !!tickUpd && !Object.keys(tickUpd).some(k => k.startsWith('cold/')), tickUpd && Object.keys(tickUpd));
  const coldGets = stats.gets.cold || 0;
  await st.withState(async () => ({ code: 200, obj: {} }), 'warm');
  ok('warm locked load skips the cold download', (stats.gets.cold || 0) === coldGets, (stats.gets.cold || 0) - coldGets);

  // deleting an archived (cancelled) event removes its cold node
  const del = await call('DELETE', '/api/mod/events/9002', null, alice);
  ok('delete cancelled event', del.code === 200, del);
  ok('its cold node is gone', !store.cold.events['9002'] && !!store.cold.events['9001'], Object.keys(store.cold.events));
  ok('crev bumped on cold change', store.meta.crev === 2, store.meta.crev);

  // switch turned off again after the split: the database stays split
  delete process.env.COLD_SPLIT;
  await sleep(350);
  await call('POST', '/api/mod/tokens', { username: 'Alice', amount: 1 }, alice);
  const still = doc();
  ok('switch off after split: /gamestate stays hot only', still.history === undefined && !still.events['9001'], still.history && still.history.length);
  ok('switch off after split: /cold left as is', JSON.parse(store.cold.history).length === 300 && !!store.cold.events['9001']);

  // a backup export taken now (300 history rows), used for the restore test below
  const exportA = JSON.parse(JSON.stringify({ gamestate: store.gamestate, cold: store.cold, meta: store.meta }));

  // partial rollback: old code appended 6 rows to /gamestate while /cold still
  // exists; the next write by this code must keep both sets
  const mixed = doc(); mixed.history = Array.from({ length: 6 }, (_, i) => ({ uid: alice, eid: '9001', mid: 'late' + i, kind: 'qual', res: 'W', mates: [], opps: [], season: 1, at: 1000 + i }));
  store.gamestate = JSON.stringify(mixed); store.meta.rev++; store.meta.wrev++;
  await sleep(350);
  await call('POST', '/api/mod/tokens', { username: 'Alice', amount: 1 }, alice);
  const coldH = JSON.parse(store.cold.history);
  ok('history in both places is merged, nothing dropped', coldH.length === 306 && coldH[305].mid === 'late5' && doc().history === undefined, coldH.length);

  // rollback script folds /cold back, then the split is turned on again:
  // crev must keep counting up so no warm cache sees an old snapshot as current
  const { unsplitDoc } = require('./scripts/data-split');
  const crevBefore = store.meta.crev;
  const folded = unsplitDoc(store.gamestate, store.cold);
  store.gamestate = folded.raw; delete store.cold; store.meta.crev = crevBefore + 1; store.meta.cgen = 'unsplit-test'; store.meta.rev++; store.meta.wrev++;
  await sleep(350);
  process.env.COLD_SPLIT = '1';
  await call('POST', '/api/mod/tokens', { username: 'Alice', amount: 1 }, alice);
  delete process.env.COLD_SPLIT;
  ok('re-split after a rollback uses a new crev, never a reused one', store.meta.crev === crevBefore + 2, [crevBefore, store.meta.crev]);
  ok('re-split keeps every history row', JSON.parse(store.cold.history).length === 306, JSON.parse(store.cold.history).length);

  // restoring the OLDER export (folded offline), whose counters happen to match
  // what this warm server has cached: only the restored rows may survive
  const restored = unsplitDoc(exportA.gamestate, exportA.cold);
  store.gamestate = restored.raw; delete store.cold;
  store.meta = Object.assign({}, exportA.meta, { crev: store.meta.crev, cgen: 'restored-test', rev: store.meta.rev + 1, wrev: store.meta.wrev + 1 });
  await sleep(350);
  await call('POST', '/api/mod/tokens', { username: 'Alice', amount: 1 }, alice);
  ok('after restoring an older export, a warm server keeps only the restored history', (doc().history || []).length === 300 && !store.cold, [(doc().history || []).length, store.cold && JSON.parse(store.cold.history).length]);

  done();
})().catch(e => { console.error('HARNESS ERROR', e); process.exit(1); });
