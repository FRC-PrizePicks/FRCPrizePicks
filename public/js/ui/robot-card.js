import { esc } from '../core/dom.js';
import { priceOf, rk, traitChip, price, robotImg } from '../core/format.js';
import { mark } from './icons.js';

// A robot as an etched plate. o: { price:false, cls, attr, foot, link:false }
export function robotCard(r, o = {}) {
  const cost = o.price === false ? 0 : priceOf(r.rank);
  const title = `<small>Team</small>${esc(r.number)}`;
  return `<div class="rcard ${o.cls || ''}" ${o.attr || ''}>
    <div class="pic"><span class="etch" aria-hidden="true">${esc(r.number)}</span>${r.image === false ? '' : `<img loading="lazy" src="${robotImg(r.id)}" alt="Team ${esc(r.number)} robot">`}</div>
    <div class="bd">
      <div class="head"><h3 class="num">${o.link === false ? title : `<a href="#/robot/${r.id}">${title}</a>`}</h3>${rk(r.rank)}<span class="sp"></span>${cost ? price(cost) : ''}</div>
      ${r.name ? `<p class="sub-line">${esc(r.name)}</p>` : ''}
      ${r.location ? `<p class="sub-line meta">${esc(r.location)}${r.rookie ? ' · rookie ' + esc(r.rookie) : ''}</p>` : ''}
      <div class="specs"><div><b>${esc(r.epa)}</b><span>EPA</span></div><div><b>${esc(r.dp)}</b><span>DP</span></div><div><b>${esc(r.capacity)}</b><span>Capacity</span></div></div>
      <div class="traits">${(r.traits || []).map(traitChip).join('')}</div>
      ${o.foot ? `<div class="foot">${o.foot}</div>` : ''}
    </div></div>`;
}

// Blue banner for an event win, carrying the FPP mark.
export const banner = (a, big) => `<div class="bwrap"><div class="banner ${big ? 'big' : ''}">${mark()}<div class="ev">${esc(a.eventName)}</div><div class="ch">Champions</div><div class="gm">${esc(a.game || 'REBUILT')}</div></div><div class="cap">${esc(a.season || '')}</div></div>`;

// Robots without an uploaded picture fall back to the etched number.
document.addEventListener('error', e => {
  if (e.target && e.target.matches && e.target.matches('.rcard .pic img')) e.target.remove();
}, true);
