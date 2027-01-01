// Ranked: pick a mode and a robot, party up, queue, and see the Elo leaderboards.
import { S } from '../core/state.js';
import { $, app, esc } from '../core/dom.js';
import { api } from '../core/api.js';
import { on } from '../core/actions.js';
import { fr, rk } from '../core/format.js';
import { icon } from '../ui/icons.js';
import { pageHead } from '../ui/page.js';
import { robotCard } from '../ui/robot-card.js';
import { nav } from '../ui/nav.js';
import { noteRanked } from '../live/ranked-status.js';

const MODES = ['2v2', '3v3'];

export async function rankedPage() {
  if (!S.pub) S.pub = await api('/api/public');
  if (!S.pub.ranked) { app(`${pageHead('Ranked')}<div class="empty">Ranked isn't open yet.</div>`, { enter: true }); return; }
  const page = S.page = { name: 'ranked', mode: '2v2', board: '2v2', robot: null, draft: '' };
  page.load = async () => show(await api('/api/ranked'), page);
  await page.load();
}

// Takes a fresh view from a poll or an action, and redraws only when it changed.
function show(d, page = S.page) {
  if (page !== S.page || page.name !== 'ranked') return; // left the page while the request was in flight
  S.offset = d.now - Date.now();
  const before = JSON.stringify(S.me.ranked);
  noteRanked(d.status);
  if (before !== JSON.stringify(d.status)) nav();
  const key = JSON.stringify(d, (k, x) => (k === 'now' ? undefined : x));
  if (key === page.key) return;
  const first = !page.key;
  page.key = key; page.data = d;
  if (d.party) { page.mode = d.party.mode; const m = d.party.members.find(x => x.uid === S.me.id); if (m && m.robot) page.robot = String(m.robot.id); }
  draw(first);
}

const robotId = () => S.page.robot || String((S.me.inventory[0] || {}).id);

function draw(enter) {
  const { data: d, mode } = S.page, p = d.party, queued = !!(p && p.queuedAt), leader = !p || p.leader, size = p ? p.members.length : 1;
  const input = $('#rk-name'), focused = !!input && document.activeElement === input;
  if (input) S.page.draft = input.value;

  const stat = m => { const s = d.stats[m]; return `<div><b>${s.elo}</b><span>${m} Elo · ${s.w}-${s.l}-${s.t}</span></div>`; };
  const rejoin = d.status.match ? `<a class="card turn next" href="#/event/${d.status.match}"><span class="chip live">Live</span><span class="big">Your ranked match</span><span class="sp"></span><span class="btn primary">Open match${icon('arrow')}</span></a>` : '';
  const invites = d.invites.map(i => `<div class="card turn"><div class="row"><span><b>${esc(i.from)}</b> invited you to a ${esc(i.mode)} party <span class="meta small">${i.members.map(esc).join(', ')}</span></span><span class="sp"></span>
      <button class="primary sm" data-act="rk-accept" data-id="${i.id}">Join</button><button class="ghost sm" data-act="rk-decline" data-id="${i.id}">Decline</button></div></div>`).join('');

  const tabs = (cur, act, off) => `<div class="tabs">${MODES.map(m => `<button class="sm ${m === cur ? '' : 'ghost'}" data-act="${act}" data-m="${m}" aria-pressed="${m === cur}" ${off && off(m) ? 'disabled' : ''}>${m}</button>`).join('')}</div>`;
  const queueCard = queued
    ? `<div class="card turn center"><h2>Finding a ${esc(p.mode)} match</h2><div class="timer cu" data-start="${p.queuedAt}">…</div>
        <p class="mute">${d.queue[p.mode]} in queue. The Elo range widens the longer you wait. Real players only.</p>
        <button data-act="rk-unqueue">Leave queue</button></div>`
    : `<div class="card"><div class="row mb"><h2>Play</h2><span class="sp"></span>${tabs(mode, 'rk-mode', m => !leader || size > +m[0])}</div>
        <p class="mute">Pick the robot you'll bring. ${d.queue[mode]} in the ${esc(mode)} queue right now.</p>
        <div class="grid g3">${S.me.inventory.map(r => robotCard(r, { price: false, link: false, cls: 'pick ' + (String(r.id) === robotId() ? 'sel' : ''), attr: `data-act="rk-robot" data-id="${r.id}"` })).join('')}</div>
        <div class="row mt"><button class="primary" data-act="rk-queue" ${leader && !d.status.match ? '' : 'disabled'}>Find a ${esc(mode)} match</button>${leader ? '' : '<span class="mute small">Your party leader starts the queue.</span>'}</div></div>`;

  const members = (p ? p.members : []).map(m => `<div class="list-row"><a href="#/player/${esc(m.username)}"><b>${esc(m.username)}</b></a><i class="dot ${m.active ? 'on' : ''}" title="${m.active ? 'Online' : 'Away'}"></i>${m.leader ? '<span class="chip">Leader</span>' : ''}<span class="sp"></span><span class="meta small">${m.elo}</span>${m.robot ? `#${esc(m.robot.number)} ${rk(m.robot.rank)}` : ''}</div>`).join('');
  const pending = p ? p.invited : [], open = leader && !queued && size + pending.length < 3;
  const friends = (S.me.friends || []).filter(f => !pending.includes(f) && !(p && p.members.some(m => m.username === f)));
  const partyCard = `<div class="card"><div class="row mb"><h3>Party</h3><span class="sp"></span>${p && (size > 1 || pending.length) ? '<button class="ghost sm" data-act="rk-leave">Leave party</button>' : ''}</div>
      ${size > 1 ? members : `<p class="mute">Queue alone, or invite up to 2 players. Open spots go to other players in the queue.</p>`}
      ${pending.map(n => `<div class="list-row"><span>${esc(n)}</span><span class="sp"></span><span class="chip">Invited</span></div>`).join('')}
      ${open ? `<label for="rk-name">Invite by username</label><div class="row"><input id="rk-name" class="w-md" value="${esc(S.page.draft)}" autocomplete="off"><button data-act="rk-invite">Invite</button></div>
        ${friends.length ? `<div class="row mt">${friends.slice(0, 8).map(f => `<button class="ghost sm" data-act="rk-invite" data-u="${esc(f)}">${icon('plus')}${esc(f)}</button>`).join('')}</div>` : ''}` : ''}</div>`;

  const rows = d.top[S.page.board].map(r => `<tr class="${r.uid === S.me.id ? 'me' : ''}"><td>${r.rank}</td><td><a href="#/player/${esc(r.username)}">${esc(r.username)}</a>${fr(r.username)}</td><td><b>${r.elo}</b></td><td>${r.w}-${r.l}-${r.t}</td></tr>`).join('');
  const board = `<div class="card"><div class="row mb"><h3>Leaderboard</h3><span class="sp"></span>${tabs(S.page.board, 'rk-board')}</div>
      ${rows ? `<div class="tscroll"><table><tr><th>#</th><th>Player</th><th>Elo</th><th>W-L-T</th></tr>${rows}</table></div>` : `<p class="mute">Nobody has played ranked ${esc(S.page.board)} yet.</p>`}</div>`;

  app(`${pageHead('Ranked', 'Wins pay 30 to 50 tokens. Beating a stronger team pays more.')}
    ${rejoin}${invites}<div class="strip mb">${MODES.map(stat).join('')}</div>
    <div class="split"><div>${queueCard}</div><div>${partyCard}${board}</div></div>`, { enter });
  if (focused && $('#rk-name')) { const el = $('#rk-name'); el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
}

const post = async (act, body) => { const page = S.page; show(await api('/api/ranked/' + act, 'POST', body || {}), page); };

on('rk-mode', el => { S.page.mode = el.dataset.m; draw(); });
on('rk-board', el => { S.page.board = el.dataset.m; draw(); });
on('rk-robot', async el => { S.page.robot = el.dataset.id; if (S.page.data.party) await post('robot', { robotId: el.dataset.id }); draw(); });
on('rk-queue', () => post('queue', { mode: S.page.mode, robotId: robotId() }));
on('rk-unqueue', () => post('unqueue'));
on('rk-leave', () => post('leave'));
on('rk-invite', async el => {
  const username = (el.dataset.u || $('#rk-name').value).trim();
  await post('invite', { username, mode: S.page.mode, robotId: robotId() });
  if (!el.dataset.u) { S.page.draft = ''; if ($('#rk-name')) $('#rk-name').value = ''; }
});
on('rk-accept', el => post('respond', { partyId: el.dataset.id, accept: true, robotId: robotId() }));
on('rk-decline', el => post('respond', { partyId: el.dataset.id, accept: false }));
