// Sign in and account creation. Auth is Firebase Auth (email/password with a
// synthetic per-username address); /api/signup provisions the game profile.
// A successful sign-in plays the 3-second loading screen.
import { S, saveCart } from '../core/state.js';
import { $, app, esc } from '../core/dom.js';
import { api } from '../core/api.js';
import { signIn } from '../firebase.js';
import { priceOf, tokens } from '../core/format.js';
import { nav } from '../ui/nav.js';
import { playLoader } from '../ui/loader.js';

function enterApp() {
  nav();
  playLoader(3000);
  location.hash = '#/home';
}

const authError = e => {
  const c = e && e.code;
  if (c === 'auth/invalid-credential' || c === 'auth/wrong-password' || c === 'auth/user-not-found' || c === 'auth/invalid-email') return 'Invalid username or password';
  if (c === 'auth/too-many-requests') return 'Too many attempts — try again later';
  if (c === 'auth/network-request-failed') return 'Network error — check your connection';
  return (e && e.message) || 'Sign in failed';
};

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
      await signIn(f.u.value, f.p.value);
      S.me = await api('/api/me');
      if (!S.me) throw new Error('Signed in but the profile did not load — try again');
      enterApp();
    } catch (e) { $('#e').textContent = authError(e); btn.disabled = false; }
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
      await api('/api/signup', 'POST', { username: f.u.value, password: f.p.value, email: f.m.value, cart: S.cart });
      await signIn(f.u.value, f.p.value);
      S.me = await api('/api/me');
      if (!S.me) throw new Error('Account created but the profile did not load — try again');
      S.cart = []; saveCart();
      enterApp();
    } catch (e) { $('#e').textContent = e.message; btn.disabled = false; }
  };
}
