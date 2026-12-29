// Moderator page: create events, manage players and tokens, run test accounts, manage robots.
import { S } from '../../core/state.js';
import { $, app, esc } from '../../core/dom.js';
import { api } from '../../core/api.js';
import { fmt, rk, traitChip } from '../../core/format.js';
import { STATUS, TYPES } from '../../data/constants.js';
import { icon } from '../../ui/icons.js';
import { pageHead } from '../../ui/page.js';
import { toast } from '../../ui/toast.js';
import { robotForm } from './robot-form.js';
import './actions.js';

export async function modPage(a, id) {
  if (!S.me.isMod) { app('<div class="card"><h2>Moderators only</h2></div>'); return; }
  S.pub = await api('/api/public');
  if (a === 'robot') return robotForm(id);
  const evs = [...new Map((await Promise.all(S.pub.divisions.map(d => api('/api/events?division=' + d)))).flat().map(e => [e.id, e])).values()].sort((x, y) => y.startAt - x.startAt);
  S.page.tests = await api('/api/mod/test-accounts');
  S.page.confirmAll = false;
  const robots = S.pub.robots.slice().sort((x, y) => x.number - y.number);
  const nowLocal = new Date(Date.now() - new Date().getTimezoneOffset() * 60000 + 3600000).toISOString().slice(0, 16);
  const divOptions = S.pub.divisions.map(d => `<option>${d}</option>`).join('');

  app(`${pageHead('Moderator')}
    <div class="grid g2">
      ${eventForm(divOptions, nowLocal)}
      ${adminCard(divOptions, nowLocal)}
    </div>
    ${eventsCard(evs)}
    ${testAccountsCard(divOptions)}
    ${robotsCard(robots)}`, { enter: !S.page.modShown });
  S.page.modShown = true;

  $('#evf').onsubmit = async ev => {
    ev.preventDefault();
    const f = ev.target;
    try {
      await api('/api/mod/events', 'POST', { name: f.name.value, division: f.division.value, type: f.type.value, startAt: new Date(f.start.value).getTime() });
      toast('Event created');
      modPage();
    } catch (e) { toast(e.message, true); }
  };
}

const eventForm = (divOptions, nowLocal) => `<div class="card"><h2>Create district event</h2><form id="evf"><label for="evn">Event name</label><input id="evn" name="name" required placeholder="Week 1 — Hopper District">
  <div class="grid g2"><div><label for="evd">Division</label><select id="evd" name="division">${divOptions}</select></div>
  <div><label for="evt">Type</label><select id="evt" name="type"><option value="district">District event (28 teams)</option><option value="dcmp">District championship (35 teams)</option></select></div></div>
  <label for="evs">Start date and time</label><input id="evs" type="datetime-local" name="start" value="${nowLocal}" required><div class="mt"><button class="primary">Create event</button></div></form></div>`;

const adminCard = (divOptions, nowLocal) => `<div class="card"><h2>Grant moderator</h2><div class="row"><input id="gu" placeholder="username" class="w-md" aria-label="Username"><button data-act="grant">Grant</button><button class="ghost" data-act="revoke">Revoke</button></div>
  <h2 class="mt">Adjust tokens</h2><div class="row"><input id="tu" placeholder="username" class="w-sm" aria-label="Username"><input id="ta" type="number" placeholder="+/- amount" class="w-xs" aria-label="Amount"><button data-act="tokens">Apply</button><span class="small meta">negative to remove</span></div>
  <h2 class="mt">Set division</h2><div class="row"><input id="du" placeholder="username" class="w-sm" aria-label="Username"><select id="dd" class="auto" aria-label="Division">${divOptions}</select><button data-act="setdiv">Apply</button></div>
  <h2 class="mt">Season</h2><p class="small mute">When district play is done, build the conference championships from each division's top 16. Then a conference winner pair plays the best-of-3 finals automatically. After the finals, start the next season.</p>
  <div class="row"><input id="cst" type="datetime-local" value="${nowLocal}" class="w-md" aria-label="Championship start"><button data-act="champ">Create conferences</button></div>
  <div class="row mt"><input id="sn" placeholder="New season (2027)" class="w-sm" aria-label="Season name"><input id="sg" placeholder="Game name" class="w-md" aria-label="Game name"><button class="ghost" data-act="season">Start new season</button></div></div>`;

function eventRow(e) {
  const divSelect = e.status === 'scheduled'
    ? ` <select data-act="evdiv" data-id="${e.id}" class="auto" title="Change district" aria-label="Change district"><option value="${e.division}" selected>${e.division}</option>${S.pub.divisions.filter(d => d !== e.division).map(d => `<option value="${d}">${d}</option>`).join('')}</select>` : '';
  const acts = [
    e.status === 'scheduled' ? `<button class="sm ghost" data-act="bots" data-id="${e.id}">Test players</button> <button class="sm" data-act="startnow" data-id="${e.id}">Start now</button>` : '',
    ['quals', 'playoffs'].includes(e.status) ? `<button class="sm ghost" data-act="ffqueue" data-id="${e.id}">Skip draft</button> <button class="sm ghost" data-act="skipmatch" data-id="${e.id}">Skip match</button>` : '',
    e.status === 'playoffs' ? `<button class="sm ghost" data-act="allianceedit" data-id="${e.id}">Alliances</button>` : '',
    !['complete', 'cancelled'].includes(e.status) ? `<button class="sm warn" data-act="evclose" data-id="${e.id}">Close</button>` : '',
    ['scheduled', 'cancelled'].includes(e.status) ? `<button class="sm ghost" data-act="evdelete" data-id="${e.id}">Delete</button>` : ''
  ].filter(Boolean).join(' ');
  return `<tr><td><a href="#/event/${e.id}">${esc(e.name)}</a></td><td>${esc(e.division)}${divSelect}</td><td>${esc(TYPES[e.type] || e.type)}</td><td>${fmt(e.startAt)}</td><td>${esc(STATUS[e.status] || e.status)}</td><td>${e.teams}/${e.maxTeams}</td><td><div class="row">${acts}</div></td></tr>`;
}

const eventsCard = evs => `<div class="card"><div class="row"><h2>Events</h2><span class="sp"></span><label for="botn" class="small meta inline-label">Test players to sign up</label><input id="botn" type="number" value="12" min="1" max="35" class="w-xs"></div>
  <div class="tscroll mt"><table><tr><th>Name</th><th>Division</th><th>Type</th><th>Starts</th><th>Status</th><th>Teams</th><th></th></tr>${evs.map(eventRow).join('') || '<tr><td class="mute">No events yet.</td></tr>'}</table></div></div>`;

const TEST_PAGE = 25;
export const testAccountRow = t => `<tr><td>${esc(t.username)}</td><td>${esc(t.division)}</td><td>${t.robots.map(esc).join(', ')}</td><td><button class="sm warn" data-act="deltest" data-u="${esc(t.username)}">Delete</button></td></tr>`;

const testAccountsCard = divOptions => {
  const tests = S.page.tests || [], shown = tests.slice(0, TEST_PAGE), hidden = tests.length - shown.length;
  return `<div class="card"><div class="row"><h2>Test accounts</h2><span class="sp"></span><span class="small mute">${tests.length} total · Password for all: <b>test1234</b></span></div>
  <div class="row mt"><input id="tn" type="number" min="1" max="100" value="10" class="w-xs" aria-label="How many"><select id="td" class="auto" aria-label="Division"><option value="random">Random divisions</option>${divOptions}</select><select id="tr" class="auto" title="Robot for all new test accounts" aria-label="Robot"><option value="">Random robots</option>${S.pub.robots.slice().sort((a, b) => a.number - b.number).map(r => `<option value="${r.id}">Team ${r.number} · ${r.rank}</option>`).join('')}</select><button data-act="mktest">Create accounts</button><span class="sp"></span><button class="${S.page.confirmAll ? 'warn' : 'ghost'}" data-act="delall">${S.page.confirmAll ? 'Click again to delete ALL test accounts' : 'Delete all test accounts'}</button></div>
  <div class="tscroll mt"><table><tr><th>Username</th><th>Division</th><th>Robots</th><th></th></tr><tbody id="testrows" data-shown="${shown.length}">${shown.map(testAccountRow).join('') || '<tr><td class="mute">No test accounts.</td></tr>'}</tbody></table></div>
  ${hidden > 0 ? `<div class="row mt"><button class="ghost" data-act="moretests">Show ${Math.min(TEST_PAGE, hidden)} more (${hidden} hidden)</button></div>` : ''}
  <div class="small meta mt">Accounts in a running event can't be deleted until it ends. "Test players" in the Events list signs existing test accounts of that district up for the event; it never creates new accounts.</div></div>`;
};

const robotsCard = robots => `<div class="card"><div class="row"><h2>Robots</h2><span class="sp"></span><a class="btn" href="#/mod/robot/new">${icon('plus')}New robot</a></div><div class="tscroll mt"><table><tr><th>Team</th><th>Rank</th><th class="num">EPA</th><th class="num">DP</th><th class="num">Cap</th><th>Traits</th><th></th></tr>${robots.map(r => `<tr><td><a href="#/robot/${r.id}">${esc(r.number)}</a></td><td>${rk(r.rank)}</td><td class="num">${r.epa}</td><td class="num">${r.dp}</td><td class="num">${r.capacity}</td><td>${r.traits.map(traitChip).join('')}</td><td><a href="#/mod/robot/${r.id}">Edit</a></td></tr>`).join('')}</table></div></div>`;
