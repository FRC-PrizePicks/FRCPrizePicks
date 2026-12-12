// Robot shop. Signed-out visitors build a starting roster from a token budget; signed-in players spend earned tokens.
import { S, saveCart } from '../core/state.js';
import { app } from '../core/dom.js';
import { api } from '../core/api.js';
import { on } from '../core/actions.js';
import { priceOf, tokens } from '../core/format.js';
import { icon } from '../ui/icons.js';
import { robotCard } from '../ui/robot-card.js';
import { pageHead } from '../ui/page.js';
import { toast } from '../ui/toast.js';
import { nav } from '../ui/nav.js';

export async function shop() {
  S.pub = await api('/api/public');
  drawShop(true);
}

function drawShop(enter) {
  const owned = new Set(S.me ? S.me.inventory.map(r => String(r.id)) : []);
  const budget = S.me ? S.me.tokens : S.pub.starting;
  S.cart = S.cart.filter(id => S.pub.robots.some(r => String(r.id) === String(id)));
  const cartRobots = S.cart.map(id => S.pub.robots.find(r => String(r.id) === String(id)));
  const cost = S.me ? 0 : cartRobots.reduce((s, r) => s + priceOf(r.rank), 0), left = budget - cost;
  const robots = S.pub.robots.slice().sort((a, b) => priceOf(b.rank) - priceOf(a.rank) || a.number - b.number);

  const sub = S.me
    ? 'Spend tokens earned from matches on more robots.'
    : `You start with ${tokens(S.pub.starting)} tokens. Buy as many robots as you can afford, then create your account.`;
  const balance = `<div class="balance" aria-label="${left.toLocaleString()} tokens ${S.me ? 'available' : 'left'}">${tokens(left)}<span class="meta small">${S.me ? 'available' : 'left'}</span></div>`;

  const cards = robots.map(r => {
    const id = String(r.id), p = priceOf(r.rank), inCart = S.cart.map(String).includes(id), has = owned.has(id);
    let foot;
    if (S.me) foot = has ? '<span class="chip ok">Owned</span>' : `<button class="primary" data-act="buy" data-id="${id}" ${p > left ? 'disabled' : ''}>Buy for ${tokens(p)}</button>`;
    else foot = inCart ? `<button class="ghost" data-act="cart" data-id="${id}">Remove from roster</button>` : `<button data-act="cart" data-id="${id}" ${p > left ? 'disabled' : ''}>Add to roster</button>`;
    return robotCard(r, { cls: inCart ? 'sel' : '', foot });
  }).join('');

  const dock = S.me ? '' : `<div class="dock"><div class="row"><span>${cartRobots.length} robot${cartRobots.length === 1 ? '' : 's'} selected · ${tokens(cost)} spent</span><span class="sp"></span><a href="#/login" class="mute">Already have an account?</a><button class="primary" data-act="toSignup" ${cartRobots.length ? '' : 'disabled'}>Create account${icon('arrow')}</button></div></div>`;

  app(`${pageHead(S.me ? 'Robot shop' : 'Build your roster', sub, balance)}<div class="grid g3">${cards}</div>${dock}`, { enter });
}

on('cart', el => {
  const id = el.dataset.id, i = S.cart.map(String).indexOf(id);
  if (i >= 0) S.cart.splice(i, 1); else S.cart.push(id);
  saveCart();
  drawShop();
});
on('toSignup', () => { location.hash = '#/signup'; });
on('buy', async el => {
  S.me = await api('/api/shop/buy', 'POST', { robotId: el.dataset.id });
  nav();
  toast('Robot added to your inventory');
  drawShop();
});
