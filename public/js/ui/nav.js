// Navigation: side rail on desktop, bottom tab bar (plus a "More" sheet) on phones, balance and sound toggle in the top bar.
import { S } from '../core/state.js';
import { $ } from '../core/dom.js';
import { api } from '../core/api.js';
import { on } from '../core/actions.js';
import { tokens } from '../core/format.js';
import { icon } from './icons.js';
import { isMuted, setMuted, unlock, play } from '../audio/synth.js';
import { noteRanked } from '../live/ranked-status.js';
import { signOutUser } from '../firebase.js';

let moreOpen = false;
export const closeMore = () => { moreOpen = false; };

const link = (href, label, name, ico) => ({ href: '#/' + href, label, name, ico });

function menu() {
  if (!S.me) {
    return {
      main: [link('shop', 'Shop', 'shop', 'shop'), link('rules', 'Rules', 'rules', 'rules'), link('login', 'Sign in', 'login', 'signin')],
      account: [], tabs: null
    };
  }
  const main = [
    link('home', 'Events', 'home', 'events'), ...(S.pub && S.pub.ranked ? [link('ranked', 'Ranked', 'ranked', 'ranked')] : []), link('shop', 'Shop', 'shop', 'shop'), link('players', 'Players', 'players', 'players'),
    link('districts', 'Districts', 'districts', 'districts')
  ];
  if (S.me.champ) main.push(link('championship', 'Championship', 'championship', 'championship'));
  main.push(link('rules', 'Rules', 'rules', 'rules'));
  const account = [link('player/' + S.me.username, 'My profile', 'player', 'profile')];
  if (S.me.isMod) account.push(link('mod', 'Moderator', 'mod', 'mod'));
  const more = main.slice(4).concat(account);
  return { main, account, tabs: main.slice(0, 4), more };
}

// A dot on Ranked while an invite is waiting or a match is on.
const badge = l => { const r = l.name === 'ranked' && S.me && S.me.ranked; return r && (r.invites || r.match) ? `<i class="dot on"></i><span class="sr-only">${r.match ? 'match in progress' : 'invite waiting'}</span>` : ''; };
const pageName = () => (S.page.name === 'signup' ? 'login' : S.page.name);

export function nav() {
  const m = menu(), cur = pageName();
  const rail = l => `<a href="${l.href}" class="nav-link ${cur === l.name ? 'on' : ''}" ${cur === l.name ? 'aria-current="page"' : ''}>${icon(l.ico)}${l.label}${badge(l)}</a>`;
  const signOut = `<button class="nav-link" data-act="logout">${icon('signout')}Sign out</button>`;
  $('#rail').innerHTML = m.main.map(rail).join('') + (S.me ? `<div class="gap"></div>${m.account.map(rail).join('')}${signOut}` : '');

  const tab = l => `<a href="${l.href}" class="tab ${cur === l.name ? 'on' : ''}" ${cur === l.name ? 'aria-current="page"' : ''}>${icon(l.ico)}<span>${l.label}${badge(l)}</span></a>`;
  const tabs = m.tabs || m.main;
  const moreActive = m.more && m.more.some(l => l.name === cur);
  $('#tabbar').innerHTML = tabs.map(tab).join('') + (m.tabs ? `<button class="tab ${moreActive || moreOpen ? 'on' : ''}" data-act="more" aria-expanded="${moreOpen}" aria-controls="sheet">${icon('more')}<span>More</span></button>` : '');
  $('#sheet').innerHTML = m.tabs && moreOpen ? `<div class="more-sheet">${m.more.map(rail).join('')}${signOut}</div>` : '';

  $('#tok').innerHTML = S.me ? `<span class="balance" title="Tokens" aria-label="${S.me.tokens.toLocaleString()} tokens">${tokens(S.me.tokens)}</span>` : '';
  $('#music-btn').innerHTML = icon('music');
  const snd = $('#sound');
  snd.hidden = !S.me;
  snd.innerHTML = icon(isMuted() ? 'mute' : 'volume');
  snd.setAttribute('aria-pressed', String(!isMuted()));
  snd.setAttribute('aria-label', isMuted() ? 'Match sounds off' : 'Match sounds on');
  snd.title = isMuted() ? 'Match sounds off' : 'Match sounds on';
}

export async function refreshMe() {
  const had = S.me, before = JSON.stringify(had), m = await api('/api/me'), next = m && m.ranked;
  if (had && (!m || !S.me)) return; // signed out meanwhile, or a token hiccup
  if (JSON.stringify(m) === before) return; // nothing new: leave the nav (and its focus) alone
  if (m && S.me) m.ranked = S.me.ranked; // keep the old status so noteRanked can see what changed
  S.me = m; S.meError = false;
  noteRanked(next);
  nav();
}

on('logout', async () => {
  try { await signOutUser(); } catch (e) { /* local sign-out anyway */ }
  S.me = null; S.meError = false; moreOpen = false;
  location.hash = '#/login';
  nav();
});
on('more', () => { moreOpen = !moreOpen; nav(); });
on('sound', () => {
  setMuted(!isMuted());
  if (!isMuted()) { unlock(); play('blip'); }
  nav();
});
document.addEventListener('click', e => {
  if (moreOpen && !e.target.closest('.more-sheet, [data-act="more"]')) { moreOpen = false; nav(); }
});
