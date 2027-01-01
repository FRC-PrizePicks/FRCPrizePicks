// Entry point: wait for Firebase Auth to restore any session, load /api/me and
// public data, render the first route, then let the loading screen go.
import { S } from './core/state.js';
import { api } from './core/api.js';
import { authReady } from './firebase.js';
import './core/actions.js';
import './audio/synth.js';
import './live/loop.js';
import { nav } from './ui/nav.js';
import { dismissBootLoader } from './ui/loader.js';
import { drawMusic } from './ui/music.js';
import { route } from './router.js';

(async () => {
  await authReady; // id token must exist before any authenticated API call
  try { S.me = await api('/api/me'); }
  catch (e) { // a failed /api/me is not the same as signed out — retry once, then flag it so the router can offer a retry instead of bouncing to login
    await new Promise(r => setTimeout(r, 1200));
    try { S.me = await api('/api/me'); } catch (e2) { S.meError = true; }
  }
  try { S.pub = await api('/api/public'); } catch (e) { /* the page that needs it reports the error */ }
  nav(); drawMusic();
  try { await route(); } finally { dismissBootLoader(1000); } // a failing first page must never leave the loader up
})();
