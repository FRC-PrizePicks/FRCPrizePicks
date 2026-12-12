import { on } from '../core/actions.js';

let returnFocus = null;

export const closeModal = () => {
  const m = document.getElementById('modal');
  if (!m) return;
  m.remove();
  if (returnFocus && document.contains(returnFocus)) returnFocus.focus();
  returnFocus = null;
};

export function openModal(innerHtml) {
  closeModal();
  returnFocus = document.activeElement;
  const m = document.createElement('div');
  m.className = 'modal';
  m.id = 'modal';
  m.setAttribute('role', 'dialog');
  m.setAttribute('aria-modal', 'true');
  m.innerHTML = `<div class="box">${innerHtml}</div>`;
  m.addEventListener('click', e => { if (e.target === m) closeModal(); });
  document.body.appendChild(m);
  const first = m.querySelector('button');
  if (first) first.focus();
}

on('closemodal', closeModal);
window.addEventListener('hashchange', closeModal);
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeModal(); });
