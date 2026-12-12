// Event page: loads the event view, picks the panels for its status, and feeds the match sounds.
import { S, } from '../../core/state.js';
import { app, esc } from '../../core/dom.js';
import { api } from '../../core/api.js';
import { fmt } from '../../core/format.js';
import { STATUS, TYPES, LIVE_STATUSES } from '../../data/constants.js';
import { pageHead } from '../../ui/page.js';
import { refreshMe } from '../../ui/nav.js';
import { observe } from '../../audio/match-sounds.js';
import { signupPanel, entrantsPanel } from './signup.js';
import { matchPanel } from './match.js';
import { myScheduleCard, scheduleCard, rankingsCard } from './schedule.js';
import { selectionPanel, alliancesCard } from './selection.js';
import { playoffPanel } from './playoffs.js';
import { resultCard } from './result.js';

export async function eventPage(id) {
  S.page = { name: 'event', id, sign: null, key: '', lsel: {}, draw: drawEvent, first: true };
  const load = async () => {
    const v = await api('/api/events/' + id);
    S.offset = v.now - Date.now();
    const key = JSON.stringify(v, (k, x) => k === 'now' ? undefined : x);
    if (key === S.page.key) return;
    S.page.key = key; S.page.v = v;
    observe(v);
    if (v.current && (v.current.phase === 'done' || v.current.phase === 'over') && S.page.doneId !== v.current.id) { S.page.doneId = v.current.id; refreshMe(); }
    drawEvent();
  };
  S.page.poll = load;
  await load();
}

function drawEvent() {
  const v = S.page.v, live = LIVE_STATUSES.includes(v.status);
  const enter = S.page.first; S.page.first = false;
  const status = `<span class="chip ${live ? 'live' : ''}">${live ? 'Live · ' : ''}${esc(STATUS[v.status] || v.status)}</span>`;
  const head = pageHead(esc(v.name), `${esc(TYPES[v.type] || v.type)} · ${esc(v.division)} · ${v.entries.length}/${v.maxTeams} teams · ${v.status === 'scheduled' ? 'starts' : 'started'} ${fmt(v.startAt)}`, status);
  let body;
  if (v.status === 'scheduled') body = signupPanel(v) + entrantsPanel(v);
  else if (v.status === 'cancelled') body = '<div class="card"><h3>Event cancelled</h3><p class="mute">At least 6 players are needed to run an event.</p></div>';
  else if (v.status === 'quals') body = matchPanel(v) + myScheduleCard(v) + `<div class="split even">${rankingsCard(v)}${scheduleCard(v)}</div>`;
  else if (v.status === 'wait') body = `<div class="card center"><h2>Qualifications complete</h2><div class="mute">Alliance selection begins in</div><div class="timer cd" data-end="${v.waitUntil}">…</div></div>${rankingsCard(v)}`;
  else if (v.status === 'selection') body = selectionPanel(v);
  else body = (v.status === 'complete' ? resultCard(v) : '') + (v.playoffs ? playoffPanel(v) : '') + (v.selection ? alliancesCard(v) : '') + rankingsCard(v) + (v.schedule ? scheduleCard(v) : '');
  app(head + body, { enter });
}
