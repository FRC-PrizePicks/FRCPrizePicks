// When to fetch the event view next (pure: no DOM, no globals, so it can be
// tested with a fake clock). Every 2 s while live, 5 s when idle, pulled forward
// to the end of the current match phase so the next phase renders right as it
// opens. That matters on an accelerated clock: the climb button only exists in
// the auto/endgame views and its window closes with the phase. In endgame the
// next poll goes to the middle of 'done' instead, so the 12000/scale ms score
// reveal isn't skipped either.
//   v      event view ({ status, current: { phase, end } }), end in server ms
//   now    client ms · offset  server-ms minus client-ms · scale  TIME_SCALE
//   rand   random source (tests pass a fixed one). Phase-end polls get up to
//          400ms of jitter (less on a fast clock) so every client doesn't hit
//          the server in the same millisecond the phase flips.
export function nextPollAt(v, now, offset, scale, liveStatuses, rand = Math.random) {
  let at = now + (liveStatuses.includes(v.status) ? 2000 : 5000);
  const c = v.current;
  if (c && c.end && c.phase !== 'done' && c.phase !== 'over') {
    const endMs = c.end - offset, jitter = rand() * Math.min(400, 4000 / (scale || 1));
    const next = (c.phase === 'endgame' ? endMs + 6000 / (scale || 1) : endMs + 50) + jitter;
    if (next < at) at = Math.max(next, now + 50);
  }
  return at;
}
