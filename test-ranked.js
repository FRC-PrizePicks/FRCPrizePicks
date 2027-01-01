'use strict';
// Ranked queue, parties, Elo and coins; early-start votes; Spotify link parsing.
// In-memory fake Firebase only: never touches a real database. Not part of the app.
process.env.RANKED = '1';
const { store, stats, st, call, ok, done, sleep, D, doc } = require('./test-harness');
const R = require('./lib/ranked');
const { spotifyEmbed } = require('./lib/music');

const edit = async fn => { // edits the stored doc, then waits out the read cache
  const d = doc(); fn(d); store.gamestate = JSON.stringify(d); store.meta.rev++; store.meta.wrev++; await sleep(350);
};

function rules() {
  const even = R.outcome(1000, 1000, 1), fav = R.outcome(1600, 1000, 1), upset = R.outcome(1000, 1600, 1);
  ok('even win: +16 Elo, 40 coins', even.delta === 16 && even.coins === 40, even);
  ok('favourite win pays about 30, upset about 50', fav.coins >= 30 && fav.coins < 33 && upset.coins > 47 && upset.coins <= 50, [fav, upset]);
  ok('coins stay within 30-50 at any gap', [-3000, -400, 0, 400, 3000].every(g => { const c = R.outcome(1000 + g, 1000, 1).coins; return c >= 30 && c <= 50; }));
  ok('ties and losses pay nothing', R.outcome(1000, 1000, 0.5).coins === 0 && R.outcome(1000, 1000, 0).coins === 0);
  ok('a win always gains and a loss always costs', R.outcome(4000, 100, 1).delta === 1 && R.outcome(100, 4000, 0).delta === -1);

  const P = (id, size, elo, waited = 0) => ({ id, size, elo, waited });
  const ids = t => t && t.map(x => x.map(p => p.id).sort().join('')).sort().join('|');
  ok('3 solos are not a 2v2', R.findMatch([P('a', 1, 1000), P('b', 1, 1000), P('c', 1, 1000)], 2) === null);
  ok('solos are split evenly', ids(R.findMatch([P('a', 1, 1090), P('b', 1, 1080), P('c', 1, 1010), P('d', 1, 1000)], 2)) === 'ad|bc');
  ok('a duo is never split', ids(R.findMatch([P('a', 2, 1000), P('b', 1, 1000), P('c', 1, 1000)], 2)) === 'a|bc');
  ok('3v3 from duos and solos', ids(R.findMatch([P('a', 2, 1000), P('b', 2, 1000), P('c', 1, 1000), P('d', 1, 1000)], 3)).length === 5);
  ok('three duos cannot make a 3v3', R.findMatch([P('a', 2, 1000), P('b', 2, 1000), P('c', 2, 1000)], 3) === null);
  ok('trio v trio', ids(R.findMatch([P('a', 3, 1000), P('b', 3, 1000)], 3)) === 'a|b');
  ok('far apart: no match yet', R.findMatch([P('a', 2, 1000, 5000), P('b', 2, 1500, 5000)], 2) === null);
  ok('far apart: matched after a minute', ids(R.findMatch([P('a', 2, 1000, 60000), P('b', 2, 2500)], 2)) === 'a|b');
  ok('an unplaceable party does not block the rest', ids(R.findMatch([P('z', 2, 3000, 9000), P('a', 2, 1000), P('b', 2, 1000)], 2)) === 'a|b');
  const t0 = Date.now();
  R.findMatch(Array.from({ length: 300 }, (_, i) => P('p' + i, 1 + i % 3, 1000 + i * 101)), 3);
  ok('a 300-party queue is searched quickly', Date.now() - t0 < 1000, Date.now() - t0);

  const id = '37i9dQZF1DXcBWIGoYBM5M', want = `https://open.spotify.com/embed/playlist/${id}?theme=0`;
  ok('Spotify link forms', [`https://open.spotify.com/playlist/${id}?si=abc`, `https://open.spotify.com/intl-de/playlist/${id}`, `spotify:playlist:${id}`, want].every(x => spotifyEmbed(x) === want));
  ok('anything else hides the player', [undefined, '', 'https://evil.example/playlist/' + id, 'javascript:alert(1)', `https://open.spotify.com/playlist/${id}"onload=x`].every(x => spotifyEmbed(x) === null));
}

(async () => {
  rules();
  const pub = await call('GET', '/api/public');
  const bot = pub.json.robots.find(r => r.number === 118).id; // C-, cheap
  const U = {};
  for (const n of ['Ann', 'Ben', 'Cam', 'Dee', 'Eve']) U[n] = (await call('POST', '/api/signup', { username: n, password: 'secret1', cart: [bot] })).json.id;
  const post = (n, act, body) => call('POST', '/api/ranked/' + act, Object.assign({ mode: '2v2', robotId: bot }, body), U[n]);
  const view = async n => (await call('GET', '/api/ranked', null, U[n])).json;

  // ---- access ----
  ok('anonymous -> 401', (await call('GET', '/api/ranked')).code === 401);
  ok('unknown mode refused', (await post('Ann', 'queue', { mode: '1v1' })).code === 400 && (await post('Ann', 'queue', { mode: 'constructor' })).code === 400);
  ok('robot must be owned', (await post('Ann', 'queue', { robotId: '1' })).code === 400);
  await call('POST', '/api/mod/test-accounts/create', { count: 5, division: 'Newton' }, U.Ann);
  const testUid = Object.keys(store.users).find(u => store.users[u].test);
  const tq = await call('POST', '/api/ranked/queue', { mode: '2v2', robotId: store.users[testUid].inventory[0] }, testUid);
  ok('test accounts cannot queue', tq.code === 403, tq);
  ok('test accounts cannot be invited', (await post('Ann', 'invite', { username: store.users[testUid].username })).code === 400);

  // ---- party ----
  ok('invite', (await post('Ann', 'invite', { username: 'ben' })).code === 200);
  let v = await view('Ben');
  ok('invite shows up, also on /api/me', v.invites.length === 1 && v.invites[0].from === 'Ann' && (await call('GET', '/api/me', null, U.Ben)).json.ranked.invites === 1, v.invites);
  ok('only the invited player can join', (await post('Cam', 'respond', { partyId: v.invites[0].id, accept: true })).code === 400);
  ok('join', (await post('Ben', 'respond', { partyId: v.invites[0].id, accept: true })).code === 200);
  ok('only the leader queues', (await post('Ben', 'queue')).code === 400);
  ok('party queues', (await post('Ann', 'queue')).json.status.queued === true);
  ok('queueing twice refused', (await post('Ann', 'queue')).code === 400);

  // ---- match ----
  await post('Cam', 'queue');
  await post('Dee', 'queue', { mode: '3v3' });
  await sleep(350);
  ok('3 players + 1 in the other mode: still waiting', (await view('Ann')).status.match === null);
  await post('Dee', 'unqueue'); await post('Dee', 'queue');
  await sleep(350);
  await view('Ann'); await sleep(350);
  v = await view('Ann');
  const eid = v.status.match;
  ok('4 players: match made', !!eid && !v.status.queued, v.status);
  const ev = doc().events[eid], m = ev.quals[0];
  const side = u => (m.red.includes(u) ? 'red' : 'blue');
  ok('premade party on one side', side(U.Ann) === side(U.Ben) && side(U.Cam) === side(U.Dee) && side(U.Ann) !== side(U.Cam), [m.red, m.blue]);
  ok('party survives, solo entries are gone', Object.values(doc().ranked.parties).length === 1);
  ok('cannot queue during a match', (await post('Cam', 'queue')).code === 400);
  ok('not listed as an event', (await call('GET', '/api/events?division=Ranked', null, U.Ann)).json.length === 0);
  const lt = stats.lockTx;
  ok('strategy goes through the unlocked live path', (await call('POST', `/api/events/${eid}/strategy`, { strategy: 'scorer' }, U.Cam)).code === 200 && stats.lockTx === lt);
  const spect = (await call('GET', '/api/events/' + eid, null, U.Eve)).json;
  ok('other side cannot see strategies', !spect.current.myStrategies && spect.current.scorePending);

  // ---- result: Ann's side is made the 1200 favourite ----
  const before = Object.fromEntries(Object.keys(U).map(n => [n, store.users[U[n]].tokens]));
  const favSide = side(U.Ann), dogSide = favSide === 'red' ? 'blue' : 'red';
  await edit(d => { const x = d.events[eid].quals[0]; x.t0 = Date.now() - (D.q + D.a + D.t + D.e + 2600); x.avg[favSide] = 1200; });
  await view('Ann');
  const fin = doc().events[eid].quals[0], win = fin.result.winner, R1 = fin.result.ranked;
  ok('scored', fin.final && Object.keys(R1).length === 4, fin.result);
  const exp = s => (win === 'tie' ? 0.5 : win === s ? 1 : 0);
  let good = true;
  for (const n of ['Ann', 'Ben', 'Cam', 'Dee']) {
    const s = side(U[n]), o = R.outcome(s === favSide ? 1200 : 1000, s === favSide ? 1000 : 1200, exp(s)), u = store.users[U[n]];
    if (u.tokens !== before[n] + o.coins || u.ranked['2v2'].elo !== 1000 + o.delta || R1[U[n]].coins !== o.coins) good = false;
  }
  ok('Elo and coins landed on every profile, once', good, [win, dogSide, R1]);
  ok('the bystander is untouched', store.users[U.Eve].tokens === before.Eve && !store.users[U.Eve].ranked);
  ok('no event history or stats from ranked', doc().history.length === 0);
  const prof = (await call('GET', '/api/users/Ann', null, U.Ben)).json;
  ok('profile: Elo shown, event record untouched', prof.ranked['2v2'].elo === R1[U.Ann].elo && prof.ranked['3v3'].elo === 1000 && prof.played === 0 && prof.eventHistory.length === 0, prof.ranked);
  const top = (await view('Eve')).top['2v2'];
  ok('leaderboard is sorted and only lists players with games', top.length === 4 && top.every((r, i) => !i || top[i - 1].elo >= r.elo), top);
  await edit(d => { d.events[eid].quals[0].t0 = Date.now() - 300000; });
  await view('Ann');
  const done1 = (await call('GET', '/api/events/' + eid, null, U.Ann)).json;
  ok('event completes and the result stays viewable', done1.status === 'complete' && done1.current.result.ranked[U.Ann].elo === R1[U.Ann].elo, done1.status);
  ok('settled exactly once', store.users[U.Ann].ranked['2v2'].elo === R1[U.Ann].elo && ['w', 't', 'l'].reduce((n, k) => n + store.users[U.Ann].ranked['2v2'][k], 0) === 1);
  await edit(d => { d.events[eid].endedAt = Date.now() - 11 * 60000; });
  await post('Eve', 'queue');
  ok('old match pruned from the doc', !doc().events[eid]);

  // ---- cleanup with nothing but polling: no write, no match to form ----
  await post('Eve', 'unqueue');
  await edit(d => {
    d.events['900'] = Object.assign({}, ev, { id: '900', status: 'complete', endedAt: Date.now() - 11 * 60000 });
    d.ranked.parties['901'] = { id: '901', mode: '2v2', leader: testUid, members: [{ uid: testUid, robotId: bot }], invites: [], queuedAt: null };
  });
  store.presence[testUid] = Date.now() - 11 * 60000;
  await sleep(3100); // the read cache re-reads presence every 3 s
  await call('GET', '/api/me', null, U.Eve); await sleep(350); await call('GET', '/api/me', null, U.Eve);
  ok('polling alone removes an expired match', !doc().events['900']);
  ok('polling alone removes an abandoned party', !doc().ranked.parties['901']);
  await sleep(350);
  const lt2 = stats.lockTx;
  await call('GET', '/api/me', null, U.Eve);
  ok('and then stops asking for ticks', stats.lockTx === lt2, stats.lockTx - lt2);

  // ---- switched off (previews, until production runs this code) ----
  for (const n of ['Cam', 'Dee', 'Eve']) await post(n, 'queue');
  await post('Ben', 'leave');
  await edit(d => { d.ranked.parties['902'] = { id: '902', mode: '2v2', leader: U.Ben, members: [{ uid: U.Ben, robotId: bot }], invites: [], queuedAt: Date.now() }; });
  const matches = () => Object.values(doc().events).filter(e => e.type === 'ranked').length;
  delete process.env.RANKED;
  const n1 = matches();
  await st.withState(async () => ({}), 'test');
  ok('off: a full queue does not create a match', matches() === n1);
  ok('off: every action is refused', (await Promise.all(['queue', 'invite', 'respond'].map(a => post('Ann', a)))).every(r => r.code === 403));
  ok('off: the client is told', (await call('GET', '/api/public')).json.ranked === false);
  process.env.RANKED = '1';
  for (const n of ['Ben', 'Cam', 'Dee', 'Eve']) await post(n, 'unqueue');
  await post('Eve', 'queue');

  // ---- away players ----
  for (const n of ['Cam', 'Dee']) await post(n, 'queue');
  await post('Ben', 'queue');
  const made = () => Object.values(doc().events).filter(e => e.type === 'ranked').length;
  await st.withState(async () => ({}), 'test');
  ok('4 solos match on the next tick', made() === 1, made());
  await edit(d => { for (const id in d.events) delete d.events[id]; d.ranked.parties = Object.fromEntries(['Ben', 'Cam', 'Dee', 'Eve'].map((n, i) => [i, { id: String(i), mode: '2v2', leader: U[n], members: [{ uid: U[n], robotId: bot }], invites: [], queuedAt: Date.now() }])); });
  store.presence[U.Eve] = Date.now() - 60000;
  await st.withState(async () => ({}), 'test');
  ok('an away player is not matched', made() === 0);
  store.presence[U.Eve] = Date.now();
  await st.withState(async () => ({}), 'test');
  ok('and is matched once back', made() === 1);

  // ---- early start ----
  const div = store.users[U.Ann].division;
  for (const n of ['Ben', 'Cam']) await call('POST', '/api/mod/division', { username: n, division: div }, U.Ann);
  for (const id in store.users) if (store.users[id].test) await call('POST', '/api/mod/division', { username: store.users[id].username, division: div }, U.Ann);
  const startAt = Date.now() + 3600000;
  const e2 = (await call('POST', '/api/mod/events', { name: 'Early', division: div, type: 'district', startAt }, U.Ann)).json.id;
  const vote = (n, b) => call('POST', `/api/events/${e2}/votestart`, { vote: b }, U[n]);
  const evt = async () => (await call('GET', '/api/events/' + e2, null, U.Ann)).json;
  ok('must be signed up to vote', (await vote('Ann')).code === 400);
  await call('POST', `/api/events/${e2}/signup`, { robotId: bot }, U.Ann);
  await call('POST', '/api/mod/test-accounts', { eventId: e2, count: 5 }, U.Ann);
  ok('test account cannot vote', (await call('POST', `/api/events/${e2}/votestart`, {}, testUid)).code === 403);
  await vote('Ann');
  let e = await evt();
  ok('a lone real player cannot start it', e.status === 'scheduled' && e.early.votes.length === 1 && e.early.real === 1, e.early);
  await call('POST', `/api/events/${e2}/signup`, { robotId: bot }, U.Ben);
  await call('POST', `/api/events/${e2}/signup`, { robotId: bot }, U.Cam);
  await vote('Ben');
  e = await evt();
  ok('2 of 3: still waiting', e.status === 'scheduled' && e.early.votes.length === 2 && e.early.real === 3, e.early);
  await vote('Ben', false);
  ok('a vote can be taken back', (await evt()).early.votes.length === 1);
  await vote('Ben'); await vote('Cam'); await sleep(350);
  await evt(); await sleep(350);
  e = await evt();
  ok('everyone voted: event is live, ahead of schedule', e.status === 'quals' && e.startAt < startAt - 3000000, [e.status, e.startAt]);
  ok('voting after the start refused', (await vote('Ann')).code === 400);
  const e3 = (await call('POST', '/api/mod/events', { name: 'Small', division: div, type: 'district', startAt }, U.Ann)).json.id;
  for (const n of ['Ann', 'Ben']) { await call('POST', `/api/events/${e3}/signup`, { robotId: bot }, U[n]); await call('POST', `/api/events/${e3}/votestart`, {}, U[n]); }
  await sleep(350);
  ok('under 6 entrants: unanimous vote does not start (and cancel) it', (await call('GET', '/api/events/' + e3, null, U.Ann)).json.status === 'scheduled');
  done();
})().catch(e => { console.error('HARNESS ERROR', e); process.exit(1); });
