// Click and change delegation. Markup carries data-act="name"; modules register handlers with on(name, fn).
import { toast } from '../ui/toast.js';

const handlers = {};
export const on = (name, fn) => { handlers[name] = fn; };
export const H = handlers; // direct access for the few handlers that call each other

document.addEventListener('click', async e => {
  const el = e.target.closest('[data-act]');
  if (!el || !handlers[el.dataset.act] || el.tagName === 'SELECT') return; // selects fire on 'change', not click
  e.preventDefault();
  try { await handlers[el.dataset.act](el, e); } catch (err) { toast(err.message, true); }
});

document.addEventListener('change', async e => {
  const el = e.target.closest('[data-act]');
  if (!el || !handlers[el.dataset.act]) return;
  try { await handlers[el.dataset.act](el, e); } catch (err) { toast(err.message, true); }
});
