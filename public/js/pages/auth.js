// Sign in and account creation. A successful sign-in plays the 3-second loading screen.
import { S, saveCart } from '../core/state.js';
import { $, app, esc } from '../core/dom.js';
import { api } from '../core/api.js';
import { priceOf, tokens } from '../core/format.js';
import { nav } from '../ui/nav.js';
import { playLoader } from '../ui/loader.js';

function enterApp() {
  nav();
  playLoader(3000);
  location.hash = '#/home';
}

export function login() {
  app(`<div class="card auth"><h2>Sign in</h2>
    <form id="f"><label for="u">Username</label><input id="u" name="u" autocomplete="username" required>
    <label for="p">Password</label><input id="p" name="p" type="password" autocomplete="current-password" required>
    <div class="err" id="e" role="alert"></div>
    <div class="row mt"><button class="primary">Sign in</button><span class="sp"></span><a href="#/shop">New here? Build your roster</a></div></form></div>`, { enter: true });
  $('#f').onsubmit = async ev => {
    ev.preventDefault();
    const f = ev.target, btn = f.querySelector('button');
    btn.disabled = true;
    try {
      S.me = await api('/api/login', 'POST', { username: f.u.value, password: f.p.value });
      enterApp();
    } catch (e) { $('#e').textContent = e.message; btn.disabled = false; }
  };
}

export async function signup() {
  S.pub = await api('/api/public');
  if (S.me) { location.hash = '#/home'; return; }
  if (!S.cart.length) { location.hash = '#/shop'; return; }
  const robots = S.cart.map(id => S.pub.robots.find(r => String(r.id) === String(id))).filter(Boolean);
  const left = S.pub.starting - robots.reduce((s, r) => s + priceOf(r.rank), 0);
  app(`<div class="card auth"><h2>Create your account</h2>
    <div class="mute small">Your roster: ${robots.map(r => `Team ${esc(r.number)} (${esc(r.rank)})`).join(', ')} · ${tokens(left)} left</div>
    <form id="f"><label for="u">Username</label><input id="u" name="u" autocomplete="username" required minlength="3" maxlength="20" pattern="[A-Za-z0-9_]+" aria-describedby="uh"><div class="meta small hint" id="uh">3–20 letters, numbers or _</div>
    <label for="p">Password</label><input id="p" name="p" type="password" autocomplete="new-password" required minlength="6">
    <label for="m">Email (optional)</label><input id="m" name="m" type="email" autocomplete="email">
    <div class="err" id="e" role="alert"></div>
    <div class="row mt"><button class="primary">Create account</button><a href="#/shop" class="mute">Back to shop</a></div></form></div>`, { enter: true });
  $('#f').onsubmit = async ev => {
    ev.preventDefault();
    const f = ev.target, btn = f.querySelector('button');
    btn.disabled = true;
    try {
      S.me = await api('/api/register', 'POST', { username: f.u.value, password: f.p.value, email: f.m.value, cart: S.cart });
      S.cart = []; saveCart();
      enterApp();
    } catch (e) { $('#e').textContent = e.message; btn.disabled = false; }
  };
}
