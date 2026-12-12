// Loading screen. Cold page loads show it only until the app is ready; signing in plays it for a full 3 seconds.
const el = () => document.getElementById('loader');
const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const bootAt = performance.now();
let timer = null;

function hide(l) {
  l.dataset.state = 'out';
  return new Promise(resolve => setTimeout(() => { l.hidden = true; l.classList.remove('run'); resolve(); }, 440));
}

// Sign-in: cut in, hold for ms (3 seconds), fade away. Resolves when it has gone.
export function playLoader(ms = 3000) {
  const l = el();
  if (!l) return Promise.resolve();
  const hold = reduced() ? Math.min(ms, 1200) : ms;
  clearTimeout(timer);
  l.hidden = false;
  l.dataset.state = 'in';
  l.classList.remove('run');
  void l.offsetWidth;
  l.style.setProperty('--loader-ms', hold + 'ms');
  l.classList.add('run');
  return new Promise(resolve => { timer = setTimeout(() => hide(l).then(resolve), hold); });
}

// Cold start: the markup already shows the loader; fade it once the app has rendered and the plate has had time to etch.
export function dismissBootLoader(minMs = 1000) {
  const l = el();
  if (!l || l.hidden || l.dataset.state === 'out') return Promise.resolve();
  const wait = Math.max(0, minMs - (performance.now() - bootAt));
  return new Promise(resolve => { timer = setTimeout(() => hide(l).then(resolve), wait); });
}
