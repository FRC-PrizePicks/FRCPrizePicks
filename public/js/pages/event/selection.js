// Alliance selection: whose pick it is, invites, the alliances board and the log.
import { S } from '../../core/state.js';
import { esc } from '../../core/dom.js';
import { api } from '../../core/api.js';
import { on } from '../../core/actions.js';
import { tn, tlink } from './helpers.js';
import { rankingsCard } from './schedule.js';

export function alliancesCard(v) {
  const s = v.selection;
  return `<div class="card"><h3>Alliances</h3><div class="stack">${s.alliances.map(a => `<div class="sub"><b>${a.label ? esc(a.label) : 'Alliance ' + esc(a.id)}</b> <span class="meta small">seed ${a.rank}</span>
    ${a.empty ? '<div class="small mute">Surrogate alliance: no robots, automatically loses</div>' : ''}${a.picks.map((u, i) => `<div class="small">${i === 0 ? '<span class="chip gold">C</span>' : '<span class="chip">' + i + '</span>'}${tlink(v, u)}${a.backup === u ? ' <span class="chip">backup</span>' : ''}</div>`).join('')}</div>`).join('')}</div></div>`;
}

export function selectionPanel(v) {
  const s = v.selection, c = s.cur, me = S.me.id;
  let turn;
  if (!c) turn = '<div class="card"><h3>Selection complete</h3></div>';
  else {
    const cap = tn(v, c.captain), mineTurn = c.phase === 'pick' && c.captain === me, mineInv = c.phase === 'invite' && c.invitee === me;
    const body = c.phase === 'pick'
      ? `<p><b>Alliance ${esc(c.aid)}</b> (${esc(cap)}) is on the clock. ${mineTurn ? '<b style="color:var(--accent)">Your pick: press Pick next to a player in the rankings.</b>' : ''}</p>${mineTurn && c.canSkip ? '<button class="ghost" data-act="skip">Skip for now</button>' : ''}`
      : `<p><b>${esc(cap)}</b>'s alliance invited <b>${esc(tn(v, c.invitee))}</b>.</p>${mineInv ? '<div class="row"><button class="ok" data-act="respond" data-a="1">Accept</button><button class="warn" data-act="respond" data-a="0">Decline</button></div><div class="small mute mt">Declining removes you from the pool for the rest of selection.</div>' : '<div class="mute small">Waiting for their answer…</div>'}`;
    turn = `<div class="card ${mineTurn || mineInv ? 'turn' : ''}"><div class="row"><h2>Round ${s.round} of ${s.rounds}</h2><span class="sp"></span><span class="timer md cd" data-end="${c.phase === 'pick' ? c.deadline : c.inviteDeadline}">…</span></div>
      ${body}<div class="small meta mt">Away players are picked or answered automatically. 45 s for a first pick, 90 s after.</div></div>`;
  }
  return turn + `<div class="split flip">${rankingsCard(v, true)}<div>${alliancesCard(v)}<div class="card"><h3>Log</h3><div class="log">${s.log.map(l => `<div>${esc(l)}</div>`).join('') || 'Nothing yet.'}</div></div></div></div>`;
}

on('pick', async el => { await api(`/api/events/${S.page.id}/pick`, 'POST', { uid: el.dataset.u }); await S.page.poll(); });
on('skip', async () => { await api(`/api/events/${S.page.id}/skip`, 'POST', {}); await S.page.poll(); });
on('respond', async el => { await api(`/api/events/${S.page.id}/respond`, 'POST', { accept: el.dataset.a === '1' }); await S.page.poll(); });
