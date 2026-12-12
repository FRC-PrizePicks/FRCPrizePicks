// Fires the five match sounds for players who are signed up for the event they are viewing.
//   match start (auto begins), auto end, teleop start, endgame signal, match end.
// Sounds fire on the server's phase boundary (c.end) so they land on the buzzer, not on the next poll.
import { S } from '../core/state.js';
import { sNow } from '../core/format.js';
import { play, lengthOf } from './synth.js';

const NEXT = { queue: 'auto', auto: 'teleop', teleop: 'endgame', endgame: 'done' };
const ON_END = {
  queue: () => play('matchStart'),
  // the teleop sound waits for the auto-end buzzer to finish, so the two never overlap
  auto: () => { play('autoEnd'); play('teleopStart', lengthOf('autoEnd') + 0.1); },
  teleop: () => play('endgame'),
  endgame: () => play('matchEnd')
};
const STALE_MS = 2500; // a boundary crossed longer ago than this is not announced

const fired = new Set();
let last = { id: null, phase: null };

// Called on every poll with the event view: catches phase changes the timer missed.
export function observe(v) {
  const c = v && v.current;
  if (!c || !v.mine) { last = { id: null, phase: null }; return; }
  if (last.id === c.id && last.phase && last.phase !== c.phase && NEXT[last.phase] === c.phase) fire(c.id, last.phase);
  last = { id: c.id, phase: c.phase };
}

// Called every 100 ms: fires on the boundary itself.
export function tick() {
  const v = S.page && S.page.v, c = v && v.current;
  if (!c || !v.mine || !ON_END[c.phase]) return;
  if (!Number.isFinite(c.end)) return; // a fresh match can briefly arrive without an end time
  const late = sNow() - c.end;
  if (late < 0) return;
  fire(c.id, c.phase, late > STALE_MS);
}

function fire(matchId, phase, silent) {
  const key = matchId + ':' + phase;
  if (fired.has(key)) return;
  fired.add(key);
  if (!silent && ON_END[phase]) ON_END[phase]();
  if (fired.size > 200) fired.clear();
}
