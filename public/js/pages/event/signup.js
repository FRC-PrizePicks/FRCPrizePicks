// Event sign-up (robot pick) and the entrants list.
import { S } from '../../core/state.js';
import { esc } from '../../core/dom.js';
import { api } from '../../core/api.js';
import { on } from '../../core/actions.js';
import { rk } from '../../core/format.js';
import { robotCard } from '../../ui/robot-card.js';
import { toast } from '../../ui/toast.js';
import { tlink, redraw } from './helpers.js';

export function signupPanel(v) {
  const inv = S.me.inventory, sel = S.page.sign || (v.mine && String(v.mine.robotId)) || String(inv[0] && inv[0].id);
  const joinable = v.type === 'district' || v.type === 'dcmp';
  const champ = (v.type === 'conference' || v.type === 'cmpfinals') && !!v.mine, canPick = joinable || champ;
  if (!v.mine && joinable && v.division !== S.me.division) {
    return `<div class="card"><h3>View only</h3><p class="mute">This is a ${esc(v.division)} district event. You can watch it and see the results, but only ${esc(v.division)} players can compete in it.</p><div class="row"><span class="mute">Starts in</span><span class="cd" data-end="${v.startAt}">…</span></div></div>`;
  }
  const title = champ ? 'Your championship robot' : v.mine ? 'You\'re signed up' : 'Sign up';
  const intro = champ
    ? 'You qualified for the championship. Choose which robot you bring; you can change it until the event starts.'
    : 'Pre-select <b>one</b> robot from your inventory to compete with. You can change it until the event starts.';
  return `<div class="card"><div class="row"><h2>${title}</h2><span class="sp"></span><span class="mute">Starts in</span><span class="timer sm cd" data-end="${v.startAt}">…</span></div>
    ${canPick ? `<p class="mute">${intro}${v.type === 'dcmp' ? ' Only the top 35 district-point earners in the division qualify.' : ''}</p>
    <div class="grid g3">${inv.map(r => robotCard(r, { price: false, link: false, cls: 'pick ' + (String(r.id) === sel ? 'sel' : ''), attr: `data-act="signpick" data-id="${r.id}"` })).join('')}</div>
    <div class="row mt"><button class="primary" data-act="signup">${v.mine ? 'Change robot' : 'Sign up with Team ' + esc((inv.find(r => String(r.id) === sel) || {}).number)}</button>${v.mine && joinable ? '<button class="ghost" data-act="withdraw">Withdraw</button>' : ''}</div>`
    : `<p class="mute">${v.mine ? 'You qualified for this event.' : 'You didn\'t qualify for this event, but you can watch it and see the results.'}</p>`}</div>`;
}

// Early start: opens the event as soon as every real entrant has voted.
function earlyPanel(v) {
  const e = v.early; if (!e || !e.canVote) return '';
  const missing = [];
  if (v.entries.length < e.minTeams) missing.push(`${e.minTeams} entrants (${v.entries.length} so far)`);
  if (e.real < e.minReal) missing.push(`${e.minReal} players who aren't test accounts`);
  return `<div class="card"><div class="row"><h3>Start early</h3><span class="sp"></span><b>${e.votes.length}/${e.real} votes</b></div>
    <p class="mute">The event starts right away once every player votes for it. Test accounts don't vote.${missing.length ? ' It also needs ' + missing.join(' and ') + '.' : ''}</p>
    <button class="${e.voted ? 'ghost' : 'primary'}" data-act="votestart" data-vote="${e.voted ? '' : '1'}">${e.voted ? 'Take back my vote' : 'Vote to start early'}</button></div>`;
}

export function entrantsPanel(v) {
  const voted = new Set((v.early && v.early.votes) || []);
  return `${earlyPanel(v)}<div class="card"><h3>Entrants (${v.entries.length}/${v.maxTeams})</h3><div class="tscroll"><table><tr><th>Player</th><th>Robot</th><th>Rank</th></tr>${v.entries.map(u => { const t = v.teams[u]; return `<tr class="${u === S.me.id ? 'me' : ''}"><td>${tlink(v, u)}${voted.has(u) ? ' <span class="chip ok">Voted to start</span>' : ''}</td><td>${t.robot ? `<a href="#/robot/${t.robot.id}">Team ${t.robot.number}</a>` : ''}</td><td>${t.robot ? rk(t.robot.rank) : ''}</td></tr>`; }).join('') || '<tr><td class="mute">Nobody yet.</td></tr>'}</table></div></div>`;
}

on('signpick', el => { S.page.sign = el.dataset.id; redraw(); });
on('signup', async () => {
  const v = S.page.v, inv = S.me.inventory;
  await api(`/api/events/${v.id}/signup`, 'POST', { robotId: S.page.sign || (v.mine && v.mine.robotId) || inv[0].id });
  toast('Robot locked in for this event');
  S.page.key = ''; await S.page.poll();
});
on('votestart', async el => { await api(`/api/events/${S.page.v.id}/votestart`, 'POST', { vote: !!el.dataset.vote }); S.page.key = ''; await S.page.poll(); });
on('withdraw', async () => { await api(`/api/events/${S.page.v.id}/signup`, 'DELETE'); S.page.key = ''; await S.page.poll(); });
