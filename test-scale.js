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

  done();
})().catch(e => { console.error('HARNESS ERROR', e); process.exit(1); });
