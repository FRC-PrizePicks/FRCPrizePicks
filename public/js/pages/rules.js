// Rules: tiers and prices, match scoring and timeline, strategies, traits.
import { S } from '../core/state.js';
import { app, esc } from '../core/dom.js';
import { api } from '../core/api.js';
import { rk, tokens, traitChip } from '../core/format.js';
import { TRAITS, STRATS } from '../data/constants.js';
import { pageHead } from '../ui/page.js';

export async function rulesPage() {
  if (!S.pub) S.pub = await api('/api/public');
  app(`${pageHead('How FPP Fantasy works')}<div class="split flip">
    <div class="card"><h3>Matches</h3><p>3v3. Each alliance's total EPA is reduced by the opposing alliance's DP, then climb points are added. Highest score wins.</p>
      <p><b>Ranking points:</b> win 3 · tie 1 · loss 0. Bonus +1 each: <b>Energized</b> (&gt;250 pts), <b>Supercharged</b> (&gt;360 pts), <b>Traversal</b> (50+ climb pts).</p>
      <p><b>Tokens:</b> +200 per win, +50 per tie.</p>
      <p><b>Timeline:</b> 1:00 queue (pick a strategy), 0:20 auto, 1:30 teleop, 0:30 endgame. Scores stay hidden until the match ends. Climb buttons unlock in the last 2 seconds of auto and endgame.</p>
      <h4>Strategies</h4>${Object.values(STRATS).map(s => `<p><b>${s[0]}</b> · ${s[1]}</p>`).join('')}
      <h4>District points</h4><p>Event winner 5 · finalist 4 · lower-bracket finalist who wins 2 · who loses 1.</p>
      <h4>Early start</h4><p>An event starts ahead of schedule once every signed-up player votes for it. It takes at least 2 players and 6 entrants. Test accounts count as entrants but don't vote.</p>
      ${S.pub.ranked ? `<h4>Ranked</h4><p>2v2 and 3v3 against other players in the queue, with the same scoring and timeline as event matches. Everyone starts at 1000 Elo, and each mode has its own rating. Wins pay 30 to 50 tokens: 40 for an even match, more for beating a stronger team. Ties and losses pay nothing. Ranked matches don't count toward district points or your event record.</p>` : ''}</div>
    <div class="card"><h3>Robot tiers and prices</h3><table>${S.pub.ranks.map(r => `<tr><td>${rk(r.rank)}</td><td class="num"><span class="price">${tokens(r.price)}</span></td></tr>`).join('')}</table></div>
  </div>
  <div class="card"><h3>Traits</h3><div class="trait-list">${Object.keys(TRAITS).map(t => `<div>${traitChip(t)}<span class="mute">${esc(TRAITS[t][1])}</span></div>`).join('')}</div></div>`, { enter: true });
}
