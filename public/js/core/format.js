// Formatting helpers and the small markup fragments shared across pages.
import { S } from './state.js';
import { esc } from './dom.js';
import { TRAITS } from '../data/constants.js';
import { icon, tk } from '../ui/icons.js';

export const rkClass = r => String(r || 'f')[0].toLowerCase();
export const rk = r => `<span class="tier ${rkClass(r)}">${esc(r)}</span>`;
export const traitChip = t => `<span class="chip" title="${esc((TRAITS[t] || [])[1] || '')}">${esc((TRAITS[t] || [t])[0])}</span>`;

export const priceOf = rank => ((S.pub && S.pub.ranks.find(x => x.rank === rank)) || {}).price || 0;
// A token amount followed by the washer icon.
export const tokens = n => `${Number(n).toLocaleString()}${tk()}`;
export const price = n => `<span class="price">${tokens(n)}</span>`;

export const fmt = ms => new Date(ms).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
export const sNow = () => Date.now() + S.offset;
export const mmss = ms => { ms = Math.max(0, Math.ceil(ms / 1000)); return Math.floor(ms / 60) + ':' + String(ms % 60).padStart(2, '0'); };

export const robotImg = id => `/api/robot-image/${id}?v=${S.imgv}`;
export const fr = name => S.me && (S.me.friends || []).includes(name) ? ` <span class="chip fr">${icon('star')}Friend</span>` : '';
