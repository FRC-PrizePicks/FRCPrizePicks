// Moderator alliance editor: swap any entrant into an alliance slot during playoffs.
import { S } from '../../core/state.js';
import { app, esc } from '../../core/dom.js';
import { api } from '../../core/api.js';
import { on } from '../../core/actions.js';
import { icon } from '../../ui/icons.js';
import { pageHead } from '../../ui/page.js';
import { toast } from '../../ui/toast.js';

export function allianceEditor(modPage) {
  const al = S.page.al;
  if (!al) return modPage();
  const d = al.d;
  const slot = (a, p, i) => `<div class="row"><span class="small mute slot-role">${esc(p.role)}</span><select data-act="alswap" data-id="${al.id}" data-aid="${esc(a.id)}" data-idx="${i}" class="auto" aria-label="${esc(p.role)}"><option value="${p.uid}" selected>${esc(p.username)} (current)</option>${d.entrants.filter(e => e.uid !== p.uid).map(e => `<option value="${e.uid}">${esc(e.username)}${e.slot === 'Unpicked' ? '' : ' · ' + esc(e.slot)}</option>`).join('')}</select></div>`;
  app(`${pageHead('Alliances')}<div class="card"><h2>${esc(d.name)}</h2>
    ${d.live ? '<p class="small" style="color:var(--tier-s)">A match is live. Changes apply from the next match onward.</p>' : ''}
    <p class="small mute">Pick any player in this event to take this slot. Players in other alliances are swapped into the slot they left. Options show where each player currently sits.</p>
    ${d.alliances.map(a => `<h3 class="mt">${esc(a.label)}</h3>${a.picks.map((p, i) => slot(a, p, i)).join('')}`).join('') || '<span class="mute">No alliances yet.</span>'}
    <div class="mt"><a class="btn ghost" href="#/mod" data-act="modback">${icon('back')}Back to moderator</a></div></div>`, { enter: true });
}

export function registerAllianceActions(modPage) {
  on('modback', () => modPage());
  on('allianceedit', async el => {
    const d = await api(`/api/mod/events/${el.dataset.id}/alliances`);
    S.page.al = { id: el.dataset.id, d };
    allianceEditor(modPage);
  });
  on('alswap', async el => {
    try {
      await api(`/api/mod/events/${el.dataset.id}/alliance`, 'POST', { aid: el.dataset.aid, index: +el.dataset.idx, uid: +el.value });
      toast('Alliance updated');
    } catch (e) { toast(e.message, true); }
    if (S.page.al && S.page.al.id === el.dataset.id) {
      S.page.al.d = await api(`/api/mod/events/${el.dataset.id}/alliances`);
      allianceEditor(modPage);
    }
  });
}
