// Your schedule, the full qualification schedule, and the rankings table.
import { S } from '../../core/state.js';
import { esc } from '../../core/dom.js';
import { rk } from '../../core/format.js';
import { icon } from '../../ui/icons.js';
import { tn, tlink } from './helpers.js';

export function myScheduleCard(v) {
  const me = S.me.id; if (!v.mine) return '';
  const mine = v.schedule.filter(m => m.red.includes(me) || m.blue.includes(me)); if (!mine.length) return '';
  const curId = v.current && v.current.id, ci = v.schedule.findIndex(m => m.id === curId);
  const next = v.schedule.findIndex((m, i) => i > ci && (m.red.includes(me) || m.blue.includes(me)));
  const n = next >= 0 ? v.schedule[next] : null, side = n && (n.red.includes(me) ? 'red' : 'blue');
  const away = next - ci;
  const nextLine = n
    ? `<div class="next"><span class="big">${esc(n.label)}</span><span class="mute">${away} match${away === 1 ? '' : 'es'} away · you're <b class="side-${side}">${side}</b> with ${n[side].filter(u => u !== me).map(u => esc(tn(v, u))).join(' &amp; ')} vs ${n[side === 'red' ? 'blue' : 'red'].map(u => esc(tn(v, u))).join(', ')}</span></div>`
    : '<p class="mute">No more qualification matches for you.</p>';
  const rows = mine.map(m => {
    const s = m.red.includes(me) ? 'red' : 'blue', o = s === 'red' ? 'blue' : 'red';
    const res = m.winner ? `${m.winner === s ? '<span class="win">W</span>' : m.winner === 'tie' ? 'T' : '<span class="side-red">L</span>'} ${m[s + '_s']}–${m[o + '_s']} · +${m.rp[s].rp} RP` : '—';
    return `<tr><td>${esc(m.label)}</td><td class="${s[0]}">${s}</td><td>${m[s].filter(u => u !== me).map(u => esc(tn(v, u))).join(', ')}</td><td>${m[o].map(u => esc(tn(v, u))).join(', ')}</td><td>${res}</td></tr>`;
  }).join('');
  return `<div class="card"><h3>Your schedule</h3>${nextLine}
    <div class="tscroll mt"><table class="sched"><tr><th>Match</th><th>Side</th><th>Teammates</th><th>Opponents</th><th>Result</th></tr>${rows}</table></div></div>`;
}

// Best alliance score of the finished qualification matches; ties share it.
export function highScore(v) {
  let score = 0, at = [];
  for (const m of v.schedule || []) for (const side of ['red', 'blue']) {
    const s = m[side + '_s'];
    if (s == null || s < score || !s) continue;
    if (s > score) { score = s; at = []; }
    at.push({ m, side });
  }
  return at.length ? { score, at } : null;
}
function highLine(v) {
  const h = highScore(v); if (!h) return '';
  return `<div class="high"><span class="fig">${h.score}</span><span><b>Event high score</b>${h.at.map(({ m, side }) => `<br>${esc(m.label)} · <span class="side-${side}">${side}</span> · ${m[side].map(u => esc(tn(v, u))).join(', ')}`).join('')}</span></div>`;
}
export const highScoreCard = v => { const line = highLine(v); return line && `<div class="card">${line}</div>`; };

export function scheduleCard(v) {
  const top = (highScore(v) || {}).score;
  const me = S.me.id;
  const nm = (l, off, sur) => l.map((u, i) => `<span style="${u === me ? 'font-weight:600;color:var(--accent)' : ''}">${esc(tn(v, u))}${(S.me.friends || []).includes(tn(v, u)) ? icon('star', 'fr-star') : ''}${sur && sur[off + i] ? '*' : ''}</span>`).join(', ');
  const rows = v.schedule.map(m => {
    const clickable = m.winner && !m.auto;
    return `<tr class="${m.red.includes(me) || m.blue.includes(me) ? 'me' : ''} ${clickable ? 'clk' : ''}" ${clickable ? `data-act="matchd" data-m="${m.id}"` : ''}><td>${esc(m.label.replace('Qual ', ''))}</td><td class="r">${nm(m.red, 0, m.sur)}</td><td class="b">${nm(m.blue, 3, m.sur)}</td><td>${m.winner ? `<span class="${m.winner === 'red' ? 'win' : ''} ${m.red_s === top ? 'hs' : ''}">${m.red_s}</span>–<span class="${m.winner === 'blue' ? 'win' : ''} ${m.blue_s === top ? 'hs' : ''}">${m.blue_s}</span>` : m.phase === 'pending' ? '' : '<span class="chip live">Live</span>'}</td></tr>`;
  }).join('');
  return `<div class="card"><h3>Qualification schedule</h3>${highLine(v)}<div class="tscroll" style="max-height:420px;overflow:auto"><table class="sched"><tr><th>#</th><th>Red</th><th>Blue</th><th>Score</th></tr>${rows}</table></div><div class="small meta mt">* surrogate (doesn't count toward rankings) · star marks a friend · select a finished match for its scoring breakdown</div></div>`;
}

export function rankingsCard(v, withPick) {
  const me = S.me.id, s = v.selection, cur = s && s.cur, myTurn = cur && cur.phase === 'pick' && cur.captain === me;
  const tag = u => {
    if (!s) return '';
    const a = s.alliances.find(a => a.picks.includes(u));
    return a ? `<span class="chip">${a.id}${a.captain === u ? ' captain' : ''}</span>` : s.declined.includes(u) ? '<span class="chip">declined</span>' : '';
  };
  const rows = v.rankings.map(r => `<tr class="${r.uid === me ? 'me' : r.rank <= 8 ? 'cap' : ''}"><td>${r.rank}</td><td>${tlink(v, r.uid)}</td><td><b>${r.rp}</b></td><td>${r.w}-${r.l}-${r.t}</td><td>${r.avg}</td><td>${r.played}</td>${withPick ? `<td>${tag(r.uid)} ${myTurn && s.available.includes(r.uid) ? `<button class="sm primary" data-act="pick" data-u="${r.uid}">Pick</button>` : ''}</td>` : ''}</tr>`).join('');
  return `<div class="card"><h3>${v.status === 'quals' ? 'Live rankings' : 'Qualification rankings'}</h3><div class="tscroll"><table><tr><th>#</th><th>Player</th><th>RP</th><th>W-L-T</th><th>Avg</th><th>MP</th>${withPick ? '<th></th>' : ''}</tr>${rows}</table></div>
    <div class="small meta mt">Sorted by ranking points, then average score. Top 8 become alliance captains.</div></div>`;
}
