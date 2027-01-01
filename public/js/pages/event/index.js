// Event page: loads the event view, picks the panels for its status, and feeds the match sounds.
import { S, } from '../../core/state.js';
import { app, esc } from '../../core/dom.js';
import { api } from '../../core/api.js';
import { fmt } from '../../core/format.js';
import { STATUS, TYPES, LIVE_STATUSES } from '../../data/constants.js';
import { nextPollAt } from '../../live/poll-schedule.js';
import { pageHead } from '../../ui/page.js';
import { refreshMe } from '../../ui/nav.js';
import { observe } from '../../audio/match-sounds.js';
import { signupPanel, entrantsPanel } from './signup.js';
import { matchPanel } from './match.js';
import { myScheduleCard, scheduleCard, rankingsCard, highScoreCard } from './schedule.js';
import { selectionPanel, alliancesCard } from './selection.js';
import { playoffPanel } from './playoffs.js';
import { resultCard } from './result.js';

export async function eventPage(id) {
  S.page = { name: 'event', id, sign: null, key: '', lsel: {}, draw: drawEvent, first: true, pollAt: Date.now() + 2000, seenFin: {} };
  const load = async () => {
    const v = await api('/api/events/' + id);
    S.offset = v.now - Date.now();
    schedulePoll(v); // before the unchanged-view early return: an identical
    // response can still mean the reveal window is still ahead
    const key = JSON.stringify(v, (k, x) => k === 'now' ? undefined : x);
    if (key === S.page.key) return;
    S.page.key = key; S.page.v = v;
    observe(v);
    noteFinished(v);
    drawEvent();
  };
  S.page.poll = load;
  await load();
}

// Match finalization awards tokens. The 'done' window is only 12000/scale ms,
// so at high TIME_SCALE a poll can jump from endgame to the next match — pick
// up finished matches from the schedule/playoff list as well as the live one.
function noteFinished(v) {
  const seen = S.page.seenFin;
  let finished = false;
  for (const m of (v.schedule || []).concat((v.playoffs && v.playoffs.matches) || [])) {
    if (m.red_s != null && !seen[m.id]) { seen[m.id] = 1; finished = true; }
  }
  const c = v.current;
  if (c && (c.phase === 'done' || c.phase === 'over') && S.page.doneId !== c.id) { S.page.doneId = c.id; finished = true; }
  if (finished) refreshMe();
}

function schedulePoll(v) {
  S.page.pollAt = nextPollAt(v, Date.now(), S.offset, (S.pub && S.pub.scale) || 1, LIVE_STATUSES);
}

function drawEvent() {
  const v = S.page.v, live = LIVE_STATUSES.includes(v.status);
  if (v.type === 'ranked') return drawRanked(v);
  const enter = S.page.first; S.page.first = false;
  const status = `<span class="chip ${live ? 'live' : ''}">${live ? 'Live · ' : ''}${esc(STATUS[v.status] || v.status)}</span>`;
  const head = pageHead(esc(v.name), `${esc(TYPES[v.type] || v.type)} · ${esc(v.division)} · ${v.entries.length}/${v.maxTeams} teams · ${v.status === 'scheduled' ? 'starts' : 'started'} ${fmt(v.startAt)}`, status);
  let body;
  if (v.status === 'scheduled') body = signupPanel(v) + entrantsPanel(v);
  else if (v.status === 'cancelled') body = '<div class="card"><h3>Event cancelled</h3><p class="mute">At least 6 players are needed to run an event.</p></div>';
  else if (v.status === 'quals') body = matchPanel(v) + myScheduleCard(v) + `<div class="split even">${rankingsCard(v)}${scheduleCard(v)}</div>`;
  else if (v.status === 'wait') body = `<div class="card center"><h2>Qualifications complete</h2><div class="mute">Alliance selection begins in</div><div class="timer cd" data-end="${v.waitUntil}">…</div></div>${highScoreCard(v)}${rankingsCard(v)}`;
  else if (v.status === 'selection') body = selectionPanel(v);
  else body = (v.status === 'complete' ? resultCard(v) : '') + (v.playoffs ? playoffPanel(v) : '') + (v.selection ? alliancesCard(v) : '') + rankingsCard(v) + (v.schedule ? scheduleCard(v) : '');
  app(head + body, { enter });
}

function drawRanked(v) {
  const live = !v.current.result;
  const enter = S.page.first; S.page.first = false;
  const status = `<span class="chip ${live ? 'live' : ''}">${live ? 'Live' : 'Complete'}</span>`;
  const again = v.mine && v.current.result ? '<a class="btn primary" href="#/ranked">Play again</a>' : '';
  app(pageHead(esc(v.name), 'Average Elo: red ' + v.current.avg.red + ' · blue ' + v.current.avg.blue, status + again) + matchPanel(v), { enter });
}
