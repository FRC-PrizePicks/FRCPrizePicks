// Playoffs: the double-elimination bracket and the captain's lineup editor.
import { S } from '../../core/state.js';
import { esc } from '../../core/dom.js';
import { api } from '../../core/api.js';
import { on } from '../../core/actions.js';
import { BR } from '../../data/constants.js';
import { toast } from '../../ui/toast.js';
import { aLabel, tn, tnum, redraw } from './helpers.js';
import { matchPanel } from './match.js';

function bmatch(v, m, n) {
  const live = v.current && m && v.current.id === m.id;
  if (!m) return `<div class="bm"><div class="h">Match ${n}</div><div class="mute">${BR[n]}</div></div>`;
  const row = (i, side) => `<div class="t ${m.winner === side ? 'w' : ''}"><span>${esc(aLabel(v, m.alliances[i]))}</span><span>${m.auto ? (m.winner === side ? 'W' : '') : m.winner ? m[side + '_s'] + (m.tie && m.winner === side ? '*' : '') : live ? '…' : ''}</span></div>`;
  const clk = m.winner && !m.auto;
  return `<div class="bm ${live ? 'live' : ''} ${clk ? 'clk' : ''}" ${clk ? `data-act="matchd" data-m="${m.id}"` : ''}><div class="h">${esc(m.label)}${m.auto ? ' · bye' : ''}${m.tie ? ' · random draw*' : ''}</div>${row(0, 'red')}${row(1, 'blue')}</div>`;
}

export function playoffPanel(v) {
  const po = v.playoffs, ms = po.matches, find = n => { const l = ms.filter(m => new RegExp('^Match ' + n + '( |$)').test(m.label)); return l[l.length - 1]; };
  const cols = [['Round 1', [1, 2, 3, 4]], ['Round 2', [7, 8, 5, 6]], ['Round 3', [9, 10]], ['Round 4', [11, 12]], ['Round 5', [13]]];
  const fin = ms.filter(m => /^Finals/.test(m.label));
  const lineups = v.selection ? v.selection.alliances.filter(a => a.captain === S.me.id && a.picks.length > 3) : [];
  const editor = lineups.length ? `<div class="card turn"><h3>Captain: set your 3-robot lineup</h3><p class="small mute">Swap in your backup between matches. Locked while your match is running.</p>${lineups.map(a => {
    const sel = S.page.lsel[a.id] || a.lineup;
    return `<div class="checks">${a.picks.map(u => `<label><input type="checkbox" data-act="lbox" data-a="${a.id}" data-u="${u}" ${sel.includes(u) ? 'checked' : ''}>${esc(tn(v, u))} ${tnum(v, u)}</label>`).join('')}</div><button class="primary mt" data-act="lineup" data-a="${a.id}">Save lineup</button>`;
  }).join('')}</div>` : '';
  return `${v.current ? matchPanel(v) : ''}
  <div class="card"><h3>Double-elimination bracket</h3><div class="bracket">${cols.map(([t, ns]) => `<div class="bcol"><h4>${t}</h4><div class="bms">${ns.map(n => bmatch(v, find(n), n)).join('')}</div></div>`).join('')}
    <div class="bcol"><h4>Finals · Bo3 (${po.fin.w[0]}–${po.fin.w[1]})</h4><div class="bms">${fin.map((m, i) => bmatch(v, m, i + 1)).join('') || '<div class="bm"><div class="mute">W11 v W13</div></div>'}</div></div></div></div>${editor}`;
}

on('lbox', el => {
  const v = S.page.v, a = v.selection.alliances.find(x => x.id === el.dataset.a);
  const sel = (S.page.lsel[a.id] || a.lineup).slice(), u = el.dataset.u, i = sel.indexOf(u);
  if (i >= 0) sel.splice(i, 1); else sel.push(u);
  S.page.lsel[a.id] = sel;
  redraw();
});
on('lineup', async el => {
  const sel = S.page.lsel[el.dataset.a];
  if (!sel) return toast('Pick 3 players first', true);
  await api(`/api/events/${S.page.id}/lineup`, 'POST', { uids: sel });
  delete S.page.lsel[el.dataset.a];
  toast('Lineup saved');
  S.page.key = ''; await S.page.poll();
});
