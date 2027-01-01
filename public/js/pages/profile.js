// Player profiles, the player search, and the account settings on your own profile.
import { S } from '../core/state.js';
import { $, app, esc } from '../core/dom.js';
import { api } from '../core/api.js';
import { on } from '../core/actions.js';
import { fr } from '../core/format.js';
import { icon } from '../ui/icons.js';
import { robotCard, banner } from '../ui/robot-card.js';
import { pageHead } from '../ui/page.js';
import { toast } from '../ui/toast.js';
import { refreshMe } from '../ui/nav.js';

export async function profilePage(name) {
  const p = await api('/api/users/' + encodeURIComponent(name)), mine = S.me && S.me.username.toLowerCase() === p.username.toLowerCase();
  const stat = (v, l) => `<div><b>${v}</b><span>${l}</span></div>`;
  const top = (t, who) => `<div><b>${who ? `<a href="#/player/${esc(who.username)}">${esc(who.username)}</a> <span class="meta small">(${who.count}×)</span>` : '—'}</b><span>${t}</span></div>`;
  const finals = p.awards.filter(a => a.type === 'finalist');
  const friendBtn = mine ? '' : `<button class="ghost" data-act="friend" data-u="${esc(p.username)}">${icon('plus')}Add friend</button>`;

  app(`${pageHead(`${esc(p.username)}${p.isMod ? ' <span class="chip">Moderator</span>' : ''}`, `${esc(p.division)} Division · joined ${new Date(p.joined).toLocaleDateString()}`, friendBtn)}
    <div class="strip">${stat(`${p.record.w}-${p.record.l}-${p.record.t}`, 'W-L-T record')}${stat(p.winPct + '%', 'Win %')}${stat(p.played, 'Matches played')}${stat(p.robots.length, 'Robots owned')}${stat(p.banners.length, 'Blue banners')}${stat(finals.length, 'Finalist awards')}${stat(p.points, 'District points')}</div>
    ${S.pub && S.pub.ranked ? `<div class="strip mt">${Object.entries(p.ranked).map(([m, s]) => stat(s.elo, `${m} Elo · ${s.w}-${s.l}-${s.t}`)).join('')}</div>` : ''}
    <div class="strip mt">${top('Lost to the most', p.lostToMost)}${top('Won vs the most', p.wonVsMost)}${top('Won with the most', p.wonWithMost)}</div>
    <h2 class="section-title">Blue banners</h2><div class="card"><div class="shelf">${p.banners.length ? p.banners.map(b => banner(b)).join('') : '<span class="mute">No banners yet.</span>'}</div></div>
    <h2>Awards</h2><div class="card">${finals.length ? finals.map(a => `<span class="chip gold">${icon('championship')}Finalist · ${esc(a.eventName)} (${esc(a.game)})</span>`).join('') : '<span class="mute">No finalist awards yet.</span>'}</div>
    <h2>Event history</h2><div class="card history">${eventHistoryHtml(p)}</div>
    <h2>Robots</h2><div class="grid g3">${p.robots.map(r => robotCard(r, { price: false })).join('') || '<div class="mute">None</div>'}</div>
    <h2 class="section-title">Friends</h2><div class="card">${p.friends.length ? p.friends.map(f => `<a class="chip" href="#/player/${esc(f)}">${esc(f)}</a>`).join('') : '<span class="mute">No friends added yet.</span>'}</div>
    ${mine ? accountCard() : ''}`, { enter: true });
}

function accountCard() {
  return `<div class="card"><h3>Account</h3>
    <label for="em">Email (optional)</label><div class="row"><input id="em" type="email" value="${esc(S.me.email)}" style="max-width:320px"><button data-act="email">Save email</button></div>
    <label for="dc">Discord user ID (optional, for match pings)</label><div class="row"><input id="dc" placeholder="e.g. 1234567890123456789" value="${esc(S.me.discord || '')}" style="max-width:320px"><button data-act="discord">Save</button>${S.me.discord ? '<span class="chip ok">Linked</span>' : ''}</div>
    <p class="small mute mt">Discord → Settings → Advanced → turn on <b>Developer Mode</b>, then right-click your name → <b>Copy User ID</b>. You'll be @mentioned in Discord when your strategy draft opens.</p>
    <div class="sub"><button class="ghost" data-act="logout">${icon('signout')}Sign out</button></div></div>`;
}

function eventHistoryHtml(p) {
  if (!p.eventHistory.length) return '<span class="mute">No events yet.</span>';
  return '<div>' + p.eventHistory.map(h => {
    const c = h.qual, pl = h.playoff, f = h.finals;
    const out = !pl ? '' : pl.outcome === 'won' ? 'won the event' : pl.outcome === 'finals' ? 'was eliminated in the Finals' : pl.outcome === 'bracket' ? `was eliminated in the Double Elimination Bracket Round ${pl.round}` : 'is still competing';
    return `<div><div><a href="#/event/${h.id}"><b>${esc(h.name)}</b></a>${h.status !== 'complete' ? ' <span class="chip live">Live</span>' : ''}</div>
      ${c ? `<p>${esc(p.username)} was rank ${c.rank} with a record of ${c.w}-${c.l}-${c.t}.</p>` : ''}
      ${f ? `<p>EPA <b>${f.epa}</b>${f.robot ? ' (Team ' + esc(f.robot) + ')' : ''} · District <b>${esc(f.district)}</b>${f.districtRank ? ' · District rank <b>#' + f.districtRank + '</b> (' + f.districtPoints + ' pts)' : ''}</p>
        <p>Blue banners: ${f.banners.length ? f.banners.map(esc).join(', ') : '<span class="mute">none</span>'}</p>` : ''}
      ${pl ? `<p>${f ? esc(p.username) + ' competed as the ' + esc(pl.role) + ' of ' + esc(pl.conf || 'Alliance ' + pl.alliance) : 'They competed in the playoffs as the ' + esc(pl.role) + ' of ' + (pl.conf ? esc(pl.conf) : 'Alliance ' + esc(pl.alliance))} and ${out}.</p>` : ''}</div>`;
  }).join('') + '</div>';
}

on('friend', async el => { await api('/api/friends', 'POST', { username: el.dataset.u }); toast('Friend added'); await refreshMe(); });
on('email', async () => { S.me = await api('/api/me/email', 'POST', { email: $('#em').value }); toast('Email saved'); });
on('discord', async () => {
  await api('/api/me/discord', 'POST', { discord: $('#dc').value });
  S.me.discord = $('#dc').value.trim();
  toast(S.me.discord ? 'Discord ID saved, you\'ll get match pings' : 'Discord ID removed');
});

export async function playersPage() {
  app(`${pageHead('Players')}<label for="q" class="sr-only">Search players</label><input id="q" placeholder="Search by username" style="max-width:380px"><div id="res" class="grid g3 mt"></div>`, { enter: true });
  const go = async () => {
    const q = $('#q');
    if (!q) return;
    const list = await api('/api/users?q=' + encodeURIComponent(q.value));
    const res = $('#res');
    if (!res) return; // navigated away while the request was in flight
    res.innerHTML = list.map(u => `<a class="card" href="#/player/${esc(u.username)}"><b>${esc(u.username)}</b>${fr(u.username)}${u.active ? '<i class="dot on" title="Online"></i><span class="sr-only">online</span>' : ''}<div class="mute small">${esc(u.division)}</div></a>`).join('') || '<span class="mute">No players found.</span>';
  };
  $('#q').oninput = go;
  go();
}
