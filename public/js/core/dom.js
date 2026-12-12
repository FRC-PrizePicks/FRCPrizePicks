export const $ = (s, r = document) => r.querySelector(s);

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ESC[c]);

// Replace the page content and replay the short entrance (only when the page changes, not on live redraws).
export const app = (html, { enter = false } = {}) => {
  const el = $('#app');
  el.innerHTML = html;
  el.classList.remove('enter');
  if (enter) { void el.offsetWidth; el.classList.add('enter'); }
};
