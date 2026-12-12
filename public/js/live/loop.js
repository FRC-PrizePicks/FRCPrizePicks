// Live updates: 1 s scheduler (event page polls every 2–5 s, other pages less often), 100 ms countdowns, climb-button unlock and match sounds.
import { S } from '../core/state.js';
import { api } from '../core/api.js';
import { mmss, sNow } from '../core/format.js';
import { nav } from '../ui/nav.js';
import { drawHome } from '../pages/home.js';
import { tick as soundTick } from '../audio/match-sounds.js';
import { LIVE_STATUSES } from '../data/constants.js';

let busy = false;

setInterval(async () => {
  if (busy || !S.me || document.hidden) return;
  busy = true;
  try {
    if (S.page.name === 'event' && S.page.poll) {
      // live events poll every 2 s, idle ones (scheduled/complete/cancelled) every 5 s
      const every = S.page.v && LIVE_STATUSES.includes(S.page.v.status) ? 2 : 5;
      if (((S.page.pt = (S.page.pt || 0) + 1) % every) === 0) await S.page.poll();
    }
    else if (S.page.name === 'home' && S.page.load && (S.page.tick = (S.page.tick || 0) + 1) % 3 === 0) {
      const before = JSON.stringify(S.page.data);
      await S.page.load();
      if (before !== JSON.stringify(S.page.data)) drawHome();
    } else if ((S.page.tick = (S.page.tick || 0) + 1) % 5 === 0) {
      // presence ping, plus a refresh of the championship tab and token balance
      const m = await api('/api/me');
      if (m && (m.champ !== S.me.champ || m.tokens !== S.me.tokens)) { S.me = m; nav(); }
    }
  } catch (e) { /* a missed poll is retried on the next tick */ } finally { busy = false; }
}, 1000);

setInterval(() => {
  document.querySelectorAll('.cd').forEach(el => { el.textContent = mmss(+el.dataset.end - sNow()); });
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
