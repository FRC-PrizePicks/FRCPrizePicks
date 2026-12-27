// Spotify mini player: the official embed for one configured link. It lives
// outside #app so music keeps playing across pages, and nothing is requested
// from Spotify until the player is opened for the first time.
import { S } from '../core/state.js';
import { $ } from '../core/dom.js';
import { on } from '../core/actions.js';

let open = false;

export function drawMusic() {
  const btn = $('#music-btn'), box = $('#music');
  btn.hidden = !(S.pub && S.pub.music);
  btn.setAttribute('aria-expanded', String(open));
  btn.setAttribute('aria-label', open ? 'Hide music player' : 'Show music player');
  btn.title = open ? 'Hide music player' : 'Show music player';
  box.classList.toggle('open', open);
  box.inert = !open;
}

on('music', () => {
  open = !open;
  if (open && !$('#music iframe')) {
    const f = document.createElement('iframe');
    f.src = S.pub.music;
    f.title = 'Spotify player';
    f.height = '152';
    f.allow = 'autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture';
    $('#music').appendChild(f);
  }
  drawMusic();
});
