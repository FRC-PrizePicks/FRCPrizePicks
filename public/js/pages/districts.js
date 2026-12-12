// District standings and the championship tab.
import { S } from '../core/state.js';
import { app, esc } from '../core/dom.js';
import { api } from '../core/api.js';
import { fmt, fr } from '../core/format.js';
import { STATUS, TYPES, LIVE_STATUSES } from '../data/constants.js';
import { pageHead } from '../ui/page.js';

export async function districtsPage(div) {
  if (!S.pub) S.pub = await api('/api/public');
  div = S.pub.divisions.includes(div) ? div : S.me.division;
  const rows = await api('/api/district/' + div);
  app(`${pageHead('District rankings')}
    <div class="tabs">${S.pub.divisions.map(d => `<a href="#/districts/${d}" class="${d === div ? 'on' : ''}">${d}</a>`).join('')}</div>
    <div class="card mt"><div class="mute small">Top 35 reach the district championship · top 16 after it advance to the FPP Fantasy Championship.</div>
    <div class="tscroll mt"><table><tr><th>#</th><th>Player</th><th class="num">Points</th><th></th></tr>${rows.map(r => `<tr class="${r.uid === S.me.id ? 'me' : ''}"><td>${r.rank}</td><td><a href="#/player/${esc(r.username)}">${esc(r.username)}</a>${fr(r.username)}</td><td class="num">${r.points}</td><td>${r.rank <= 16 ? '<span class="chip gold">Championship zone</span>' : r.rank <= 35 ? '<span class="chip ok">DCMP zone</span>' : ''}</td></tr>`).join('')}</table></div></div>`, { enter: true });
}

export async function championshipPage() {
  const evs = await api('/api/events?division=Championship'), me = S.me;
  const card = e => `<a class="card" href="#/event/${e.id}"><div class="row"><h3>${esc(e.name)}</h3><span class="sp"></span>${LIVE_STATUSES.includes(e.status) ? '<span class="chip live">Live</span>' : ''}${e.joined ? '<span class="chip ok">You qualified</span>' : ''}</div>
    <div class="mute small">${esc(TYPES[e.type] || e.type)} · ${esc(STATUS[e.status] || e.status)}</div><div class="row mt small"><span>${e.status === 'scheduled' ? 'Starts ' : 'Started '}${fmt(e.startAt)}</span><span class="sp"></span><span>${e.teams} teams</span></div></a>`;
  const conf = evs.filter(e => e.type === 'conference'), fin = evs.filter(e => e.type === 'cmpfinals');
  app(`${pageHead(`${esc(me.season.name)} Championship`, evs.some(e => e.joined) ? 'You qualified for the championship. Open your conference before it starts to choose which robot you bring.' : 'You can watch every conference and the finals and see all results.')}
    <h2>Finals</h2><div class="grid g2">${fin.map(card).join('') || '<div class="empty">The finals are created automatically when both conferences end.</div>'}</div>
    <h2 class="section-title">Conferences</h2><div class="grid g2">${conf.map(card).join('') || '<div class="empty">No conferences yet.</div>'}</div>`, { enter: true });
}
