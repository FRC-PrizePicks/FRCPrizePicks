'use strict';
// Live-action test: strategy picks and climbs go through the unlocked /live
// fast path, are judged by arrival time, and land in the final score.
// Real-time clock (TIME_SCALE=1); match phases are placed by rewriting the
// match's t0 in the fake database. In-memory fake Firebase only: never
// touches a real database. Not part of the app.
const { store, stats, st, game, call, ok, done, sleep, D, doc, setMatchClock } = require('./test-harness');

const locked = () => st.withState(() => ({ code: 200, obj: {} }), 'test'); // a locked turn that does nothing but tick + persist

(async () => {
  const pub = await call('GET', '/api/public');
  const climber = pub.json.robots.find(r => r.number === 2910); // B rank (6000 tokens), l3_climb
  ok('climbing robot is affordable', !!climber && climber.traits.includes('l3_climb'));
  const su = await call('POST', '/api/signup', { username: 'Alice', password: 'secret1', cart: [climber.id] });
  ok('signup', su.code === 200 && su.json.isMod, su);
  const alice = su.json.id, div = su.json.division;

  const ev = await call('POST', '/api/mod/events', { name: 'Live Test', division: div, type: 'district', startAt: Date.now() + 3600000 }, alice);
  const eid = ev.json.id;
  await call('POST', `/api/events/${eid}/signup`, { robotId: climber.id }, alice);
  const t = await call('POST', '/api/mod/test-accounts/create', { count: 5, division: div }, alice);
  ok('test accounts', t.code === 200 && t.json.created.length === 5, t.json);
  for (const acc of t.json.created) {
    const us = await call('GET', '/api/users?q=' + acc.username, null, alice);
    const uid = us.json.find(x => x.username === acc.username).id;
    const me = await call('GET', '/api/me', null, uid);
    await call('POST', `/api/events/${eid}/signup`, { robotId: me.json.inventory[0].id }, uid);
  }
  await call('POST', `/api/mod/events/${eid}/start`, {}, alice);
  const v0 = await call('GET', `/api/events/${eid}`, null, alice);
  ok('event in quals, match in queue', v0.json.status === 'quals' && v0.json.current && v0.json.current.phase === 'queue', v0.json.status);
  const mid = v0.json.current.id;
  await sleep(350);

  // ---- strategy during the queue: unlocked ----
  let lt = stats.lockTx;
  const s1 = await call('POST', `/api/events/${eid}/strategy`, { strategy: 'scorer' }, alice);
  ok('strategy accepted', s1.code === 200, s1);
  ok('strategy took no lock', stats.lockTx === lt, stats.lockTx - lt);
  ok('strategy written to /live', store.live && store.live[eid][mid].strat[alice] === 'scorer', store.live);
  ok('meta/lrev bumped', store.meta.lrev >= 1, store.meta.lrev);
  const v1 = await call('GET', `/api/events/${eid}`, null, alice);
  ok('event view shows the strategy right away', v1.json.current.myStrategies[alice] === 'scorer', v1.json.current.myStrategies);

  const c0 = await call('POST', `/api/events/${eid}/climb`, {}, alice);
  ok('climb during queue rejected', c0.code === 400 && /last 2 seconds/.test(c0.json.error), c0);
  const anon = await call('POST', `/api/events/${eid}/strategy`, { strategy: 'scorer' });
  ok('anonymous strategy -> 401', anon.code === 401, anon.code);
  const badS = await call('POST', `/api/events/${eid}/strategy`, { strategy: 'defense' }, alice);
  ok('strategy not allowed for robot -> 400', badS.code === 400, badS);

  // ---- locked fallback stages the same /live write ----
  lt = stats.lockTx;
  const req = { method: 'POST', url: `/api/events/${eid}/strategy`, headers: { authorization: 'Bearer ' + alice }, body: { strategy: 'blended' } };
  const fb = await st.withState(ctx => { ctx.at = Date.now(); return game.handleApi(req, {}, new URL(req.url, 'http://x'), ctx); }, 'test');
  ok('locked fallback accepted', fb.code === 200, fb);
  ok('locked fallback took the lock', stats.lockTx > lt);
  ok('locked fallback wrote /live, not just the doc', store.live[eid][mid].strat[alice] === 'blended', store.live[eid][mid]);
  await sleep(350);
  await call('POST', `/api/events/${eid}/strategy`, { strategy: 'scorer' }, alice);

  // ---- auto climb in the last 1.5s of auto: unlocked, even with a tick pending ----
  await setMatchClock(eid, D.q + D.a - 1500);
  lt = stats.lockTx;
  const burst = await Promise.all([1, 2, 3, 4, 5].map(() => call('POST', `/api/events/${eid}/climb`, {}, alice)));
  ok('5 simultaneous auto climbs all accepted', burst.every(r => r.code === 200 && r.json.a === true), burst.map(r => r.code));
  ok('auto climbs took no lock', stats.lockTx === lt, stats.lockTx - lt);
  ok('auto climb in /live', store.live[eid][mid].climbs[alice].a === true, store.live[eid][mid]);

  // ---- endgame climb judged by ARRIVAL time ----
  // now is 300ms past the buzzer; the request arrived 500ms before it
  const m = await setMatchClock(eid, D.q + D.a + D.t + D.e + 300 - 350);
  const eEnd = m.t0 + D.q + D.a + D.t + D.e;
  const late = await call('POST', `/api/events/${eid}/climb`, {}, alice, eEnd - 500);
  ok('climb that arrived in the window counts even though it ran after the buzzer', late.code === 200 && late.json.e === true, late);
  const tooLate = await call('POST', `/api/events/${eid}/climb`, {}, alice, eEnd + 100);
  ok('climb that arrived after the buzzer rejected', tooLate.code === 400, tooLate);

  // ---- grace: no scoring right after the buzzer ----
  await call('GET', `/api/events/${eid}`, null, alice);
  const dm = doc().events[eid].quals[0];
  ok('match not scored inside the grace window', dm.phase === 'done' && !dm.final, { phase: dm.phase, final: dm.final });

  // ---- past the grace: scored with the live climbs + strategy, /live cleaned up ----
  await setMatchClock(eid, D.q + D.a + D.t + D.e + 2600);
  await call('GET', `/api/events/${eid}`, null, alice);
  const fm = doc().events[eid].quals[0];
  ok('match scored after the grace', fm.final === true, fm.phase);
  ok('scored match carries both climbs', fm.climbs[alice] && fm.climbs[alice].a && fm.climbs[alice].e, fm.climbs[alice]);
  ok('scored match carries the strategy', fm.strat[alice] === 'scorer', fm.strat[alice]);
  const sealed1 = store.live[eid][mid];
  ok('the turn that scores keeps the sealed inbox', sealed1.closed === true && !!sealed1.climbs, sealed1);
  await locked(); // any later locked turn compacts it
  ok('/live keeps only a closed marker once the score is in the database', JSON.stringify(store.live[eid][mid]) === '{"closed":true}', store.live);
  const md = await call('GET', `/api/events/${eid}/match/${mid}`, null, alice);
  const mine = md.json && [...md.json.red, ...md.json.blue].find(x => x.uid === alice);
  ok('match details show the climbs', mine && mine.climb.a && mine.climb.e, mine && mine.climb);
  const side = md.json.red.some(x => x.uid === alice) ? 'red' : 'blue';
  ok('climb points in the score (15 auto + 30 L3)', md.json.result[side].climb >= 45, md.json.result[side].climb);

  // ---- a climb that arrived in time but runs after scoring: refused, never a silent 200 ----
  const after = await call('POST', `/api/events/${eid}/climb`, {}, alice, eEnd - 500);
  ok('climb processed after scoring gets a clear error, not a 200', after.code === 409 || after.code === 400, after);
  ok('...and nothing new lands in the closed /live node', JSON.stringify(store.live[eid][mid]) === '{"closed":true}', store.live[eid][mid]);

  // ---- next match: race between an unlocked write and scoring ----
  await setMatchClock(eid, D.q + D.a + D.t + D.e + D.g + 500); // match 1 over: the next one starts
  await call('GET', `/api/events/${eid}`, null, alice);
  const ev2 = doc().events[eid], m2 = ev2.quals[ev2.cur];
  ok('next match started', ev2.cur === 1 && m2.phase === 'queue', { cur: ev2.cur, phase: m2.phase });
  // a teammate pick (depends on fresh presence) always takes the locked path
  const [p1, p2] = m2.red;
  lt = stats.lockTx;
  await call('POST', `/api/events/${eid}/strategy`, { uid: p2, strategy: 'blended' }, p1);
  ok('strategy pick for a teammate goes through the locked path', stats.lockTx > lt, stats.lockTx - lt);
  ok('no write into a /live match node ever goes through a plain update (only transactions)',
    !stats.rootUpdates.some(u => Object.keys(u).some(k => /^live\/[^/]+\/[^/]+(\/|$)/.test(k))),
    stats.rootUpdates.flatMap(u => Object.keys(u).filter(k => k.startsWith('live/'))));
  // a climb that commits to /live AFTER the scoring request loaded the world,
  // but before scoring: the close transaction must still pick it up
  await setMatchClock(eid, D.q + D.a + D.t + D.e + 2600);
  const realDue = game.dueToScore;
  game.dueToScore = t => {
    const due = realDue(t);
    if (due.length) { store.live = store.live || {}; const n = ((store.live[eid] = store.live[eid] || {})[m2.id] = store.live[eid][m2.id] || {}); (n.climbs = n.climbs || {})[p1] = { e: true }; }
    return due;
  };
  await call('GET', `/api/events/${eid}`, null, alice);
  game.dueToScore = realDue;
  const s2 = doc().events[eid].quals[1];
  ok('match 2 scored', s2.final === true, s2.phase);
  ok('climb written between the world load and scoring is scored', !!(s2.climbs[p1] && s2.climbs[p1].e), s2.climbs[p1]);

  // ---- the score save fails after the inbox was sealed: nothing accepted is lost ----
  await setMatchClock(eid, D.q + D.a + D.t + D.e + D.g + 500); // match 2 over: match 3 starts
  await call('GET', `/api/events/${eid}`, null, alice);
  const ev3 = doc().events[eid], m3 = ev3.quals[ev3.cur], [q1] = m3.red;
  ok('match 3 started', ev3.cur === 2 && m3.phase === 'queue', { cur: ev3.cur, phase: m3.phase });
  // an acknowledged endgame climb already sitting in the inbox (tryLive committed it)
  ((store.live[eid] = store.live[eid] || {})[m3.id] = { climbs: { [q1]: { e: true } } });
  await setMatchClock(eid, D.q + D.a + D.t + D.e + 2600);
  stats.failRootUpdates = 1;
  const failed = await call('GET', `/api/events/${eid}`, null, alice);
  ok('the injected score-save failure happened', stats.failRootUpdates === 0, failed.code);
  ok('match 3 still unscored in the database after the failed save', !doc().events[eid].quals[2].final, doc().events[eid].quals[2].phase);
  const sealed = store.live[eid][m3.id];
  ok('sealed inbox still holds the accepted climb after the failed save', sealed.closed === true && !!(sealed.climbs && sealed.climbs[q1] && sealed.climbs[q1].e), sealed);
  await sleep(350);
  stats.trace = [];
  await call('GET', `/api/events/${eid}`, null, alice);
  const s3 = doc().events[eid].quals[2];
  ok('retry scores match 3', s3.final === true, s3.phase);
  ok('retry keeps the acknowledged climb', !!(s3.climbs && s3.climbs[q1] && s3.climbs[q1].e), s3.climbs);
  const lastUpd = stats.trace.lastIndexOf('update');
  ok('the scoring turn writes nothing to /live after its update commits (no late step can turn it into a 503)',
    lastUpd >= 0 && !stats.trace.slice(lastUpd + 1).some(x => x.startsWith('tx:live/')), stats.trace);
  ok('inbox still sealed with the climb right after scoring', !!(store.live[eid][m3.id].climbs || {})[q1], store.live[eid][m3.id]);
  await locked();
  ok('a later locked turn compacts the inbox', JSON.stringify(store.live[eid][m3.id]) === '{"closed":true}', store.live[eid][m3.id]);

  // ---- a request that timed out while an earlier /live step stalled never starts its staged pick ----
  await setMatchClock(eid, D.q + D.a + D.t + D.e + D.g + 500); // match 3 over: match 4 starts
  await call('GET', `/api/events/${eid}`, null, alice);
  const ev4 = doc().events[eid], m4 = ev4.quals[ev4.cur], [r1, r2] = m4.red;
  ok('match 4 started', ev4.cur === 3 && m4.phase === 'queue', { cur: ev4.cur, phase: m4.phase });
  const lockedPick = (uid, strategy) => { const rq = { method: 'POST', url: `/api/events/${eid}/strategy`, headers: { authorization: 'Bearer ' + uid }, body: { strategy } };
    return st.withState(ctx => { ctx.at = Date.now(); return game.handleApi(rq, {}, new URL(rq.url, 'http://x'), ctx); }, 'test').then(r => ({ code: r.code, json: r.obj }), e => ({ code: e.code || 500, json: { error: e.message } })); };
  const ok1 = await lockedPick(r1, 'blended');
  ok('baseline pick saved', ok1.code === 200 && store.live[eid][m4.id].strat[r1] === 'blended', ok1);
  store.live[eid][m3.id] = { closed: true, climbs: { [q1]: { e: true } } }; // match 3's inbox, still waiting to be compacted
  let release; stats.txGate = { ['live/' + eid + '/' + m3.id]: new Promise(r => { release = r; }) };
  const stalled = await lockedPick(r1, 'scorer');
  ok('a pick whose turn stalls on compaction times out', stalled.code === 503, stalled);
  release(); await sleep(50); stats.txGate = null;
  ok('the expired request never writes its staged pick', store.live[eid][m4.id].strat[r1] === 'blended', store.live[eid][m4.id]);
  ok('no overlapping paths in any root update', true); // the fake throws on overlap; reaching here means none

  done();
})().catch(e => { console.error('HARNESS ERROR', e); process.exit(1); });
