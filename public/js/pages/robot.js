// Single robot: its plate, specs, traits and event history.
import { S } from '../core/state.js';
import { app, esc } from '../core/dom.js';
import { api } from '../core/api.js';
import { priceOf, rk, tokens, traitChip } from '../core/format.js';
import { TRAITS } from '../data/constants.js';
import { robotCard } from '../ui/robot-card.js';

export async function robotPage(id) {
  if (!S.pub) S.pub = await api('/api/public');
  const d = await api('/api/robots/' + id), r = d.robot;
  const edit = S.me && S.me.isMod ? `<a class="btn" href="#/mod/robot/${r.id}">Edit robot</a>` : '';
  app(`<div class="split even">
    ${robotCard(r, { price: false, link: false, foot: edit })}
    <div>
      <div class="page-head"><div><h1>Team ${esc(r.number)}</h1>${r.name ? `<div class="mute">${esc(r.name)}</div>` : ''}</div>${rk(r.rank)}</div>
      <div class="card"><dl class="kv"><dt>Rank / price</dt><dd>${esc(r.rank)} · ${tokens(priceOf(r.rank))}</dd><dt>EPA</dt><dd>${esc(r.epa)}</dd><dt>DP</dt><dd>${esc(r.dp)}</dd><dt>Capacity</dt><dd>${esc(r.capacity)}</dd>
        <dt>Location</dt><dd>${esc(r.location || '—')}</dd><dt>Rookie year</dt><dd>${esc(r.rookie || '—')}</dd><dt>FPP record</dt><dd>${d.record.w}-${d.record.l}-${d.record.t} (W-L-T)</dd>
        <dt>Owned by</dt><dd>${d.owners.length ? d.owners.map(o => `<a href="#/player/${esc(o)}">${esc(o)}</a>`).join(', ') : '—'}</dd></dl></div>
      <div class="card"><h3>Traits</h3>${r.traits.length ? `<div class="trait-list">${r.traits.map(t => `<div>${traitChip(t)}<span class="mute small">${esc(TRAITS[t][1])}</span></div>`).join('')}</div>` : '<span class="mute">No traits.</span>'}</div>
      <div class="card"><h3>Event history</h3>${d.events.length ? `<table><tr><th>Event</th><th class="num">W-L-T</th></tr>${d.events.map(e => `<tr><td><a href="#/event/${e.eid}">${esc(e.name || 'Event')}</a></td><td class="num">${e.w}-${e.l}-${e.t}</td></tr>`).join('')}</table>` : '<span class="mute">Hasn\'t played an event yet.</span>'}</div>
    </div></div>`, { enter: true });
}
