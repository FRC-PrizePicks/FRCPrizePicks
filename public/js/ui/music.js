// Spotify mini player: the official embed for one configured link. The top bar
// button turns music on and off. Off removes the embed, which is what stops
// playback, and nothing is requested from Spotify until music is turned on.
// The player lives outside #app so it keeps playing across pages, and it can be
// minimized without stopping. Both choices are remembered on this device.
import { S } from '../core/state.js';
import { $ } from '../core/dom.js';
import { on } from '../core/actions.js';
import { icon } from './icons.js';

const KEY = 'fpp-music'; // 'off' | 'on' | 'min'
let mode = 'off';
try { const v = localStorage.getItem(KEY); if (v === 'on' || v === 'min') mode = v; } catch (e) { /* storage blocked: default off */ }
const setMode = m => { mode = m; try { localStorage.setItem(KEY, m); } catch (e) { /* storage blocked */ } drawMusic(); };

export function drawMusic() {
  const btn = $('#music-btn'), box = $('#music'), show = $('#music-show'), src = S.pub && S.pub.music;
  const playing = !!src && mode !== 'off', open = playing && mode === 'on';
  btn.hidden = !src;
  btn.innerHTML = icon(playing ? 'music' : 'musicoff');
  btn.setAttribute('aria-pressed', String(playing));
  btn.setAttribute('aria-label', playing ? 'Music on' : 'Music off');
  btn.title = playing ? 'Music on' : 'Music off';

  let f = $('iframe', box);
  if (!playing && f) f.remove();
  if (playing && !f) {
    f = document.createElement('iframe');
    f.src = src;
    f.title = 'Spotify player';
    f.height = '152';
    f.allow = 'autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture';
    box.appendChild(f);
  }
  box.classList.toggle('open', open);
  box.inert = !open;
  show.hidden = !playing || open;
}

on('music', () => setMode(mode === 'off' ? 'on' : 'off'));
on('music-min', () => { setMode('min'); $('#music-show').focus(); });
on('music-show', () => { setMode('on'); $('#music [data-act="music-min"]').focus(); });
