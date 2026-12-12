// Fake-clock test for the event-poll schedule (run: node test-poll.mjs).
import { readFileSync } from 'fs';
// the browser module is ESM inside a CommonJS package, so load its source as ESM directly
const { nextPollAt } = await import('data:text/javascript;base64,' + readFileSync(new URL('./public/js/live/poll-schedule.js', import.meta.url)).toString('base64'));
const LIVE = ['quals', 'selection', 'playoffs'];
let fail = 0;
const ok = (n, c, x) => { console.log(c ? '  ok' : '  FAIL', n, c ? '' : JSON.stringify(x)); if (!c) fail++; };

// Simulates a client polling at the scheduled times through one match at
// TIME_SCALE; returns the phases it observed and the time spent in each.
function simulate(scale, latency) {
  const D = { queue: 60000 / scale, auto: 20000 / scale, teleop: 90000 / scale, endgame: 30000 / scale, done: 12000 / scale };
  const t0 = 1_000_000, order = ['queue', 'auto', 'teleop', 'endgame', 'done'];
  const bounds = []; let t = t0; for (const p of order) { bounds.push([p, t, t + D[p]]); t += D[p]; }
  const phaseAt = x => { const b = bounds.find(([, s, e]) => x >= s && x < e); return b ? b : null; };
  const seen = {}; let now = t0 + 137; // arbitrary poll phase
  for (let guard = 0; guard < 500; guard++) {
    const b = phaseAt(now); if (!b) break;
    const served = now + latency / 2;                       // server evaluates mid-flight
    const sb = phaseAt(served); if (!sb) break;
    const arrive = now + latency;
    seen[sb[0]] = seen[sb[0]] || { at: arrive, left: sb[2] - arrive };
    const v = { status: 'quals', current: { phase: sb[0], end: sb[2] } };
    now = Math.max(nextPollAt(v, arrive, 0, scale, LIVE), arrive);
  }
  return seen;
}

for (const scale of [1, 20, 40]) {
  const s = simulate(scale, 100);
  if (scale <= 40) {
    ok(`scale ${scale}: endgame view arrives while the 2 s climb window is still open`, s.endgame && s.endgame.left >= Math.min(2000, 30000 / scale) - 400, s.endgame);
    ok(`scale ${scale}: auto view arrives`, !!s.auto, s);
    ok(`scale ${scale}: done (score reveal) observed`, !!s.done, s);
  } else {
    ok(`scale ${scale}: done observed`, !!s.done, s);
  }
}
// slow default clock keeps the plain cadence mid-phase
ok('scale 1 mid-teleop keeps 2 s cadence', nextPollAt({ status: 'quals', current: { phase: 'teleop', end: 1e9 } }, 5000, 0, 1, LIVE) === 7000);
ok('idle event polls every 5 s', nextPollAt({ status: 'complete' }, 5000, 0, 1, LIVE) === 10000);
process.exit(fail ? 1 : 0);
