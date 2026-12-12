// Small helpers shared by the event page panels.
import { S } from '../../core/state.js';
import { esc } from '../../core/dom.js';
import { fr } from '../../core/format.js';

export const tn = (v, u) => (v.teams[u] || {}).username || '?';
export const tnum = (v, u) => v.teams[u] && v.teams[u].robot ? '#' + v.teams[u].robot.number : '';
export const tlink = (v, u, sur) => `<a href="#/player/${esc(tn(v, u))}">${esc(tn(v, u))}</a> <span class="meta small">${tnum(v, u)}</span>${sur ? ' <span class="chip">surrogate</span>' : ''}${fr(tn(v, u))}`;

export const aLabel = (v, id) => {
  const a = v.selection && v.selection.alliances.find(x => x.id === id);
  return a ? (a.label ? a.label : a.empty ? `${a.id} · Surrogate` : `${a.id} · ${tn(v, a.captain)}`) : '—';
};

// Panels redraw the page through this so they do not import the page module (which imports them).
export const redraw = () => { if (S.page.draw) S.page.draw(); };
export const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
