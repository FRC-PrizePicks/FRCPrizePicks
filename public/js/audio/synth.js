// Match sound effects: the FRC field sounds in /audio, played with the Web Audio API.
// Browsers keep audio locked until a user gesture, so unlock() runs on the first tap or key press.
const KEY = 'fpp-sound';

const FILES = {
  matchStart: 'frc-start-sound.mp3', // auto begins
  autoEnd: 'frc-end.mp3',            // auto ends (the buzzer)
  teleopStart: 'frc-resume.mp3',     // teleop begins
  endgame: 'frc-warning.mp3',        // endgame signal
  matchEnd: 'frc-end.mp3'            // match over
};

let ctx = null;
let master = null;
let muted = false;
const buffers = {}; // name -> decoded AudioBuffer
try { muted = localStorage.getItem(KEY) === 'off'; } catch (e) { /* storage blocked: default on */ }

function ensure() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = 0.9;
    master.connect(ctx.destination);
    loadFiles();
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return ctx;
}

function loadFiles() {
  Object.entries(FILES).forEach(async ([name, file]) => {
    try {
      const res = await fetch('/audio/' + file);
      if (res.ok) buffers[name] = await ctx.decodeAudioData(await res.arrayBuffer());
    } catch (e) { /* a missing or bad file stays silent */ }
  });
}

export const unlock = () => { ensure(); };
export const isMuted = () => muted;
// True when sound is on but the browser has not yet allowed audio (no gesture so far).
export const needsUnlock = () => !muted && (!ctx || ctx.state !== 'running');
export function setMuted(m) {
  muted = !!m;
  try { localStorage.setItem(KEY, muted ? 'off' : 'on'); } catch (e) { /* storage blocked */ }
}

// Length in seconds of a sound (0 until its file has loaded).
export const lengthOf = name => (buffers[name] && buffers[name].duration) || 0;

// Short two-note confirmation when sound is switched on.
function blip(c) {
  [[660, 0], [880, 0.09]].forEach(([f, t]) => {
    const o = c.createOscillator(), g = c.createGain(), t0 = c.currentTime + t;
    o.type = 'sine'; o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(0.2, t0 + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.11);
    o.connect(g); g.connect(master); o.start(t0); o.stop(t0 + 0.13);
  });
}

// Play a match sound by name. delay is in seconds. Silent when muted or when the browser has not unlocked audio.
export function play(name, delay = 0) {
  if (muted) return;
  const c = ensure();
  if (!c || c.state !== 'running') return;
  const go = () => {
    if (muted) return;
    if (name === 'blip') return blip(c);
    const buffer = buffers[name];
    if (!buffer) return;
    const src = c.createBufferSource();
    src.buffer = buffer;
    src.connect(master);
    src.start();
  };
  if (delay > 0) setTimeout(go, delay * 1000); else go();
}

['pointerdown', 'keydown', 'touchstart'].forEach(ev =>
  document.addEventListener(ev, () => { if (!muted) unlock(); }, { capture: true, passive: true }));
