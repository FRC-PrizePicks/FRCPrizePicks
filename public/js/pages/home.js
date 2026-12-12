// Home: the player's events for their district, their robots, and the district top five.
import { S } from '../core/state.js';
import { app, esc } from '../core/dom.js';
import { api } from '../core/api.js';
import { on } from '../core/actions.js';
import { fmt, fr, rk, tokens } from '../core/format.js';
import { STATUS, TYPES, LIVE_STATUSES } from '../data/constants.js';
import { icon } from '../ui/icons.js';
import { pageHead } from '../ui/page.js';

export async function home() {
  if (!S.pub) S.pub = await api('/api/public');
  S.page.div = S.page.div || S.me.division;
  S.page.load = async () => {
    const [evs, dist] = await Promise.all([api('/api/events?division=' + S.page.div), api('/api/district/' + S.page.div)]);
    S.page.data = { evs, dist };
  };
  await S.page.load();
  drawHome(true);
}

// One monumental line: the event the player should look at next.
function nextBand(evs) {
  const mine = evs.filter(e => e.joined && e.status !== 'complete' && e.status !== 'cancelled');
  const live = mine.find(e => LIVE_STATUSES.includes(e.status)) || mine.find(e => e.status === 'wait');
  const soon = mine.filter(e => e.status === 'scheduled').sort((a, b) => a.startAt - b.startAt)[0];
  if (live) return `<a class="card turn next" href="#/event/${live.id}"><span class="chip live">Live</span><span class="big">${esc(live.name)}</span><span class="sp"></span><span class="btn primary">Open event${icon('arrow')}</span></a>`;
  if (soon) return `<a class="card next" href="#/event/${soon.id}"><span class="meta">Starts in</span><span class="big cd" data-end="${soon.startAt}">…</span><span class="mute">${esc(soon.name)}</span></a>`;
  return '';
}

export function drawHome(enter) {
  const { evs, dist } = S.page.data, me = S.me, season = me.season;
  const myRank = dist.find(d => d.uid === me.id);
  const evCard = e => `<a class="card" href="#/event/${e.id}">
      <div class="row"><h3>${esc(e.name)}</h3><span class="sp"></span>${LIVE_STATUSES.includes(e.status) ? '<span class="chip live">Live</span>' : ''}${e.joined ? '<span class="chip ok">Signed up</span>' : ''}</div>
      <div class="mute small">${esc(TYPES[e.type] || e.type)} · ${esc(e.division)} · ${esc(STATUS[e.status] || e.status)}</div>
      <div class="row mt small"><span>${e.status === 'scheduled' ? 'Starts ' : 'Started '}${fmt(e.startAt)}</span><span class="sp"></span><span>${e.teams}/${e.maxTeams} teams</span></div></a>`;
  const viewOnly = S.page.div !== me.division && !me.isMod
    ? `<div class="card mute small">You're viewing the ${esc(S.page.div)} district. You can open its events and results, but only ${esc(S.page.div)} players can compete in them.</div>` : '';

  app(`${pageHead(`${esc(season.name)} · ${esc(season.game)}`, `${esc(me.division)} Division${myRank ? ` · ${myRank.points} district pts · #${myRank.rank}` : ''}`)}
    ${nextBand(evs)}
    <div class="split">
      <div>
        <div class="row mb"><h2>Events</h2><span class="sp"></span><div class="tabs">${S.pub.divisions.map(d => `<a href="#" data-act="div" data-d="${d}" class="${d === S.page.div ? 'on' : ''}">${d}${d === me.division ? icon('star') : ''}</a>`).join('')}</div></div>
        ${viewOnly}
        <div class="stack">${evs.length ? evs.map(evCard).join('') : '<div class="empty">No events yet. A moderator creates district events, so check back soon.</div>'}</div>
      </div>
      <div>
        <div class="card"><h3>Your robots</h3>${me.inventory.map(r => `<div class="list-row"><a href="#/robot/${r.id}"><b>Team ${esc(r.number)}</b></a>${rk(r.rank)}<span class="sp"></span><span class="meta small">EPA ${esc(r.epa)} · DP ${esc(r.dp)}</span></div>`).join('')}
          <a class="btn mt" href="#/shop">Shop for more</a></div>
        <div class="card"><h3>${esc(S.page.div)} district top 5</h3><table>${dist.slice(0, 5).map(d => `<tr class="${d.uid === me.id ? 'me' : ''}"><td>${d.rank}</td><td><a href="#/player/${esc(d.username)}">${esc(d.username)}</a>${fr(d.username)}</td><td class="num">${d.points}</td></tr>`).join('') || '<tr><td class="mute">No players yet</td></tr>'}</table>
          <a href="#/districts/${esc(S.page.div)}" class="small">Full standings</a></div>
      </div>
    </div>`, { enter });
}

on('div', el => { S.page.div = el.dataset.d; return S.page.load().then(() => drawHome()); });
