#!/usr/bin/env node
'use strict';
// Load test for the /api/* surface. Simulates N virtual players polling the
// same endpoints the browser client polls, and reports latency percentiles
// plus status-code counts.
//
//   node scripts/loadtest.js --base https://preview.example.com --players 44 --seconds 60
//
// Auth modes (pick one):
//   --signup            create N accounts via POST /api/signup, then sign in
//                       through the Firebase Auth REST API (needs --api-key or
//                       reads it from <base>/firebase-config.js)
//   --token TOKEN       reuse one ID token for every player (lock-contention
//                       test only — does not exercise per-user auth paths)
//   --probe             NO auth at all: rotates GET /api/public, GET /api/me
//                       (anon), GET /api/events (anon), and POST /api/signup
//                       with an invalid username — the last still runs a full
//                       locked load->tick->persist cycle but writes nothing.
//                       This is the only mode that is safe against production.
//
// Options:
//   --event ID          poll GET /api/events/ID every ~2s like the event page
//                       (default: GET /api/events?division=DIV every ~2s)
//   --division NAME     division for the events-list poll (default: first in /api/public)
//   --writes            each player signs up for --event once at start
//   --ramp MS           stagger worker starts (default 500)
const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a.startsWith('--')) args[a.slice(2)] = process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[++i] : true;
}
const BASE = String(args.base || 'http://localhost:3000').replace(/\/+$/, '');
// Vercel deployment-protection bypass for preview URLs (--bypass or env)
const BYPASS = args.bypass || process.env.VERCEL_AUTOMATION_BYPASS_SECRET || '';
const HDRS = BYPASS ? { 'x-vercel-protection-bypass': BYPASS } : {};
const PLAYERS = +args.players || 44;
const SECONDS = +args.seconds || 60;
const RAMP = +args.ramp || 500;
const PROBE = !!args.probe;
const SIGNUP = !!args.signup;
const WRITES = !!args.writes;
const SETTLE = +args.settle || 0; // pause after provisioning, before workers start
const EVENT_ID = args.event ? String(args.event) : null;
let DIVISION = args.division ? String(args.division) : null;
let API_KEY = args['api-key'] ? String(args['api-key']) : null;

if (!PROBE && !SIGNUP && !args.token) { console.error('need --signup, --token, or --probe'); process.exit(2); }

// ---------- metrics ----------
const stats = new Map(); // label -> { n, ok, codes:{}, lat:[] }
function rec(label, code, ms, ok) {
  let s = stats.get(label); if (!s) stats.set(label, s = { n: 0, ok: 0, codes: {}, lat: [] });
  s.n++; s.codes[code] = (s.codes[code] || 0) + 1; if (ok) s.ok++;
  s.lat.push(ms);
}
const pct = (arr, p) => { if (!arr.length) return 0; const i = Math.min(arr.length - 1, Math.floor(arr.length * p)); return arr.sort((a, b) => a - b)[i]; };

call._logged = new Set();
async function call(label, method, path, body, token) {
  const t0 = performance.now();
  let code = 0, ok = false, json = null;
  try {
    const r = await fetch(BASE + path, {
      method,
      headers: Object.assign({ 'Content-Type': 'application/json' }, HDRS, token ? { authorization: 'Bearer ' + token } : {}),
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
    });
    code = r.status; ok = r.status >= 200 && r.status < 300;
    const txt = await r.text().catch(() => '');
    try { json = txt ? JSON.parse(txt) : null; } catch (e) {}
  } catch (e) { code = 'ERR'; }
  rec(label, code, performance.now() - t0, ok);
  if (!ok && label.startsWith('setup/') && json && json.error && !call._logged.has(label + json.error)) {
    call._logged.add(label + json.error);
    console.error('  !! ' + label + ' -> ' + code + ' ' + json.error);
  }
  return { code, ok, json };
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- auth ----------
const AUTH_URL = args['auth-url'] || 'https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword';
async function apiKey() {
  if (API_KEY) return API_KEY;
  if (args['auth-url']) return 'emu'; // the Auth emulator ignores the key
  const t = await (await fetch(BASE + '/firebase-config.js', { headers: HDRS })).text();
  const m = t.match(/apiKey:\s*"([^"]+)"/);
  if (!m) throw new Error('could not read apiKey from /firebase-config.js — pass --api-key');
  return m[1];
}
async function signInToken(username, password, key) {
  const r = await fetch(`${AUTH_URL}?key=${key}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: username.toLowerCase() + '@fpp.invalid', password, returnSecureToken: true }),
  });
  const j = await r.json();
  if (!j.idToken) throw new Error('signIn failed for ' + username + ': ' + JSON.stringify(j));
  return j.idToken;
}
async function provision(i) {
  // pick an affordable robot from the public catalog, like a real signup
  const pub = await (await fetch(BASE + '/api/public', { headers: HDRS })).json();
  const priceOf = r => (pub.ranks.find(x => x.rank === r.rank) || {}).price || 1e9;
  const rb = pub.robots.filter(r => priceOf(r) <= 6000).sort((a, b) => priceOf(a) - priceOf(b))[0];
  const username = 'lt' + Date.now().toString(36) + i;
  const password = 'Loadtest1!';
  const su = await call('setup/signup', 'POST', '/api/signup', { username, password, cart: [rb.id] });
  if (su.code !== 200) throw new Error('signup failed: ' + su.code);
  return signInToken(username, password, await apiKey());
}

// ---------- workers ----------
async function playerLoop(token, idx) {
  const meEvery = 5000;
  let nextMe = 0, nextEv = 0, joined = false;
  if (WRITES && EVENT_ID) { // one signup write per player, like a real join
    const me = await call('setup/me', 'GET', '/api/me', undefined, token);
    const rb = me.json && me.json.inventory && me.json.inventory[0];
    const rbId = rb && (rb.id || rb);
    if (rbId) await call('setup/event-signup', 'POST', `/api/events/${EVENT_ID}/signup`, { robotId: rbId }, token);
    joined = true;
  }
  for (;;) {
    const now = Date.now();
    if (now >= nextMe) { await call('GET /api/me', 'GET', '/api/me', undefined, token); nextMe = now + meEvery; }
    if (now >= nextEv) {
      const path = EVENT_ID ? `/api/events/${EVENT_ID}` : `/api/events?division=${encodeURIComponent(DIVISION || '')}`;
      await call('GET ' + path, 'GET', path, undefined, token);
      nextEv = now + 2000; // client polls every ~2s during live events
    }
    await sleep(250); // scheduling granularity like the client's 1s/100ms timers
  }
}
async function probeLoop(idx) {
  const seq = [
    ['GET /api/public', 'GET', '/api/public'],
    ['GET /api/me anon', 'GET', '/api/me'],
    ['GET /api/events anon', 'GET', '/api/events'],
    ['POST /api/signup invalid', 'POST', '/api/signup', { username: 'a!', password: 'x', cart: [] }],
  ];
  let i = idx % seq.length;
  for (;;) {
    const [label, m, p, b] = seq[i++ % seq.length];
    await call(label, m, p, b);
    await sleep(400 + Math.random() * 600);
  }
}

// ---------- run ----------
(async () => {
  // discover division if needed
  if (!PROBE && !DIVISION && !EVENT_ID) {
    const pub = await (await fetch(BASE + '/api/public', { headers: HDRS })).json();
    DIVISION = (pub.divisions || [])[0] || '';
  }
  console.log(`loadtest: base=${BASE} players=${PLAYERS} seconds=${SECONDS} mode=${PROBE ? 'probe' : SIGNUP ? 'signup' : 'token'}`);
  const t0 = Date.now();
  const workers = [];
  if (PROBE) {
    for (let i = 0; i < PLAYERS; i++) workers.push((async () => { await sleep(i * RAMP / PLAYERS); await probeLoop(i); })());
  } else {
    const tokens = [];
    if (SIGNUP) {
      console.log('provisioning ' + PLAYERS + ' accounts…');
      for (let i = 0; i < PLAYERS; i += 8) {
        await Promise.all(Array.from({ length: Math.min(8, PLAYERS - i) }, async (_, j) => tokens.push(await provision(i + j))));
        process.stdout.write('.');
      }
      console.log('\n' + tokens.length + ' tokens ready');
    } else tokens.push(args.token);
    if (SETTLE) { console.log('settling ' + SETTLE + 'ms…'); await sleep(SETTLE); }
    for (let i = 0; i < PLAYERS; i++) {
      const token = tokens[i % tokens.length];
      workers.push((async () => { await sleep(i * RAMP / PLAYERS); await playerLoop(token, i); })());
    }
  }
  await sleep(SECONDS * 1000);
  const wall = (Date.now() - t0) / 1000;
  console.log('\n=== results (' + wall.toFixed(0) + 's wall, ' + PLAYERS + ' workers) ===');
  let total = 0, ok = 0, codes = {};
  for (const [label, s] of [...stats.entries()].sort()) {
    total += s.n; ok += s.ok;
    for (const c in s.codes) codes[c] = (codes[c] || 0) + s.codes[c];
    console.log(
      label.padEnd(42),
      'n=' + String(s.n).padStart(6),
      'ok=' + String(s.ok).padStart(6),
      'p50=' + pct(s.lat, 0.5).toFixed(0).padStart(5) + 'ms',
      'p95=' + pct(s.lat, 0.95).toFixed(0).padStart(5) + 'ms',
      'p99=' + pct(s.lat, 0.99).toFixed(0).padStart(5) + 'ms',
      JSON.stringify(s.codes)
    );
  }
  console.log('TOTAL'.padEnd(42), 'n=' + total, 'ok=' + ok, 'req/s=' + (total / wall).toFixed(1), JSON.stringify(codes));
  process.exit(0);
})().catch(e => { console.error('loadtest failed:', e); process.exit(1); });
