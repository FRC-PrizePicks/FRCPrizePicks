// Hash router. Signed-out visitors can see the shop, rules, sign-in and sign-up; everything else needs an account.
import { S } from './core/state.js';
import { app, esc } from './core/dom.js';
import { nav, closeMore } from './ui/nav.js';
import { shop } from './pages/shop.js';
import { login, signup } from './pages/auth.js';
import { home } from './pages/home.js';
import { robotPage } from './pages/robot.js';
import { profilePage, playersPage } from './pages/profile.js';
import { districtsPage, championshipPage } from './pages/districts.js';
import { rulesPage } from './pages/rules.js';
import { rankedPage } from './pages/ranked.js';
import { eventPage } from './pages/event/index.js';
import { modPage } from './pages/mod/index.js';

const OPEN = ['', 'shop', 'login', 'signup', 'rules'];

export async function route() {
  const parts = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
  const [a, b] = parts;
  S.page = { name: a || (S.me ? 'home' : 'shop') };
  closeMore();
  nav();
  window.scrollTo(0, 0);
  try {
    if (!S.me && !OPEN.includes(a || '')) {
      if (S.meError) { app(`<div class="card"><h2>Server busy</h2><p class="err">We couldn't verify your session. Check your connection and try again.</p><a class="btn" href="#/">Try again</a></div>`); return; }
      location.hash = '#/login'; return;
    }
    switch (a || '') {
      case '': return await (S.me ? home() : shop());
      case 'shop': return await shop();
      case 'login': return await login();
      case 'signup': return await signup();
      case 'home': return await home();
      case 'event': return await eventPage(b);
      case 'robot': return await robotPage(b);
      case 'player': return await profilePage(b);
      case 'players': return await playersPage();
      case 'ranked': return await rankedPage();
      case 'districts': return await districtsPage(b);
      case 'championship': return await championshipPage();
      case 'rules': return await rulesPage();
      case 'mod': return await modPage(b, parts[2]);
      default: location.hash = '#/';
    }
  } catch (e) {
    app(`<div class="card"><h2>Something went wrong</h2><p class="err">${esc(e.message)}</p><a class="btn" href="#/">Home</a></div>`);
  }
}

window.addEventListener('hashchange', route);
