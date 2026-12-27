// Live updates: 1 s scheduler (the event page schedules its own polls via
// S.page.pollAt, other pages poll on a counter), 100 ms countdowns and
// climb-button unlock, match sounds.
import { S } from '../core/state.js';
import { mmss, sNow } from '../core/format.js';
import { refreshMe } from '../ui/nav.js';
import { drawHome } from '../pages/home.js';
import { tick as soundTick } from '../audio/match-sounds.js';
import { isQueued } from './ranked-status.js';
import { LIVE_STATUSES } from '../data/constants.js';

let busy = false;

// Fires a scheduled event poll. pollAt is pushed out first so a slow response
// can't retrigger from the 100 ms timer; if the load fails, the pushed-out
// value retries on the normal cadence instead of hot-looping.
function fireEventPoll() {
  S.page.pollAt = Date.now() + (S.page.v && LIVE_STATUSES.includes(S.page.v.status) ? 2000 : 5000);
  return S.page.poll();
}

setInterval(async () => {
  // a queued player keeps polling in a background tab, or matchmaking would see them as away
  if (busy || !S.me || (document.hidden && !isQueued())) return;
  busy = true;
  try {
    if (S.page.name === 'event' && S.page.poll) {
      if (S.page.pollAt && Date.now() >= S.page.pollAt) await fireEventPoll();
      if (isQueued() && (S.page.tick = (S.page.tick || 0) + 1) % 5 === 0) await refreshMe();
    }
    else if (S.page.name === 'ranked') {
      if (S.page.load && (S.page.tick = (S.page.tick || 0) + 1) % 2 === 0) await S.page.load();
    }
    else if (S.page.name === 'home' && S.page.load && (S.page.tick = (S.page.tick || 0) + 1) % 3 === 0) {
      const before = JSON.stringify(S.page.data);
      await S.page.load();
      if (before !== JSON.stringify(S.page.data)) drawHome();
      if (S.page.tick % 6 === 0) await refreshMe();
    } else if ((S.page.tick = (S.page.tick || 0) + 1) % 5 === 0) {
      await refreshMe(); // presence ping, plus balance, championship tab and ranked status
    }
  } catch (e) { /* a missed poll is retried on the next tick */ } finally { busy = false; }
}, 1000);

setInterval(() => {
  // the event page can pull a poll in between 1 s ticks (score-reveal window)
  if (!busy && S.me && !document.hidden && S.page.name === 'event' && S.page.pollAt && Date.now() >= S.page.pollAt) fireEventPoll().catch(() => {});
  document.querySelectorAll('.cd').forEach(el => { el.textContent = mmss(+el.dataset.end - sNow()); });
  document.querySelectorAll('.cu').forEach(el => { el.textContent = mmss(sNow() - +el.dataset.start); });
  document.querySelectorAll('[data-open]').forEach(el => {
    if (el.dataset.locked) return;
    const ok = sNow() >= +el.dataset.open;
    el.disabled = !ok;
    el.classList.toggle('ready', ok);
  });
  document.querySelectorAll('.progress i').forEach(el => {
    const s = +el.dataset.start, e = +el.dataset.end;
    el.style.width = Math.min(100, Math.max(0, 100 * (sNow() - s) / (e - s))) + '%';
  });
  soundTick();
}, 100);
