// Final results card and the scoring breakdown modal for a finished match.
import { S } from '../../core/state.js';
import { esc } from '../../core/dom.js';
import { api } from '../../core/api.js';
import { on } from '../../core/actions.js';
import { fr, rk, traitChip } from '../../core/format.js';
import { STRATS } from '../../data/constants.js';
import { banner } from '../../ui/robot-card.js';
import { openModal } from '../../ui/modal.js';
import { aLabel, cap, tlink } from './helpers.js';
import { resultBlock } from './match.js';

export function resultCard(v) {
  const r = v.result, me = S.me.id, won = r.champion.includes(me);
  return `<div class="card center"><h2>${esc(v.name)}: final results</h2>
    <div class="grid g2"><div><h4>Champions</h4>${r.champion.map(u => `<div class="win">${tlink(v, u)}</div>`).join('')}</div><div><h4>Finalists</h4>${r.finalist.map(u => `<div>${tlink(v, u)}</div>`).join('')}</div></div>
    ${won ? `<div class="mt" style="display:flex;justify-content:center">${banner({ eventName: v.name, game: v.game }, true)}</div><div class="win mt">You won a blue banner. Find it on your profile.</div>` : ''}</div>`;
}

on('matchd', async el => {
  const d = await api(`/api/events/${S.page.id}/match/${el.dataset.m}`), v = S.page.v;
  const col = side => `<div class="ally ${side}"><h4><span class="side">${cap(side)} alliance${d.alliances ? ' · ' + esc(aLabel(v, d.alliances[side === 'red' ? 0 : 1])) : ''}</span></h4>${d[side].map(t => `<div class="tm"><div class="row"><a href="#/player/${esc(t.username)}"><b>${esc(t.username)}</b></a>${fr(t.username)}<span class="sp"></span>${t.robot ? `#${t.robot.number} ${rk(t.robot.rank)}` : ''}</div>
    ${t.robot ? `<div class="small mute">EPA ${t.robot.epa} · DP ${t.robot.dp} · cap ${t.robot.capacity}</div><div>${(t.robot.traits || []).map(traitChip).join('')}</div>` : ''}
    <div class="small">Strategy: <b>${t.strategy ? STRATS[t.strategy][0] : '—'}</b>${t.climb.a ? ' · Auto climb' : ''}${t.climb.e ? ' · Endgame climb' : ''}</div></div>`).join('')}</div>`;
  openModal(`<div class="row"><h2>${esc(d.label)} · scoring</h2><span class="sp"></span><button class="ghost sm" data-act="closemodal">Close</button></div><div class="alliances mt">${col('red')}${col('blue')}</div>${resultBlock({ result: d.result })}`);
});
