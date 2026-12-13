// Moderator action handlers (data-act buttons on the moderator page).
import { S } from '../../core/state.js';
import { $ } from '../../core/dom.js';
import { api } from '../../core/api.js';
import { on } from '../../core/actions.js';
import { toast } from '../../ui/toast.js';
import { refreshMe } from '../../ui/nav.js';
import { modPage, testAccountRow } from './index.js';
import { registerAllianceActions } from './alliance-editor.js';

registerAllianceActions(modPage);

const reload = () => modPage();

on('startnow', async el => { await api(`/api/mod/events/${el.dataset.id}/start`, 'POST', {}); toast('Event starting'); reload(); });
on('bots', async el => {
  const r = await api('/api/mod/test-accounts', 'POST', { eventId: el.dataset.id, count: +$('#botn').value || 12 });
  toast(r.created.length + ' existing test players signed up');
  reload();
});
on('mktest', async () => {
  const r = await api('/api/mod/test-accounts/create', 'POST', { count: +$('#tn').value || 1, division: $('#td').value, robotId: $('#tr').value || undefined });
  toast(r.created.length + ' test accounts created' + (r.failed ? ', ' + r.failed + ' failed' : ''));
  reload();
});
on('moretests', () => {
  const tb = $('#testrows');
  if (!tb || !S.page.tests) return;
  const all = S.page.tests, shown = +tb.dataset.shown || 0;
  const next = Math.min(all.length, shown + 25);
  tb.insertAdjacentHTML('beforeend', all.slice(shown, next).map(testAccountRow).join(''));
  tb.dataset.shown = next;
  if (next >= all.length) { const btn = $('[data-act=moretests]'); if (btn) btn.parentElement.remove(); }
});
on('deltest', async el => { await api('/api/mod/test-accounts', 'DELETE', { username: el.dataset.u }); toast('Deleted'); reload(); });
on('delall', async () => {
  const b = $('[data-act=delall]');
  if (!S.page.confirmAll) {
    S.page.confirmAll = true;
    setTimeout(() => {
      if (S.page.confirmAll && S.page.name === 'mod') {
        S.page.confirmAll = false;
        const btn = $('[data-act=delall]');
        if (btn) { btn.className = 'ghost'; btn.textContent = 'Delete all test accounts'; }
      }
    }, 4000);
    b.className = 'warn'; b.textContent = 'Click again to delete ALL test accounts';
    return;
  }
  const r = await api('/api/mod/test-accounts', 'DELETE', { all: true });
  toast(r.deleted + ' deleted' + (r.skipped ? ', ' + r.skipped + ' skipped (in a running event)' : ''));
  reload();
});
on('grant', async () => { await api('/api/mod/grant', 'POST', { username: $('#gu').value }); toast('Moderator granted'); });
on('revoke', async () => { await api('/api/mod/grant', 'POST', { username: $('#gu').value, revoke: true }); toast('Moderator revoked'); });
on('tokens', async () => {
  const r = await api('/api/mod/tokens', 'POST', { username: $('#tu').value, amount: +$('#ta').value });
  toast(r.username + ' now has ' + r.tokens.toLocaleString() + ' tokens');
});
on('setdiv', async () => {
  const r = await api('/api/mod/division', 'POST', { username: $('#du').value, division: $('#dd').value });
  toast(r.username + ' → ' + r.division);
});
on('evclose', async el => { await api(`/api/mod/events/${el.dataset.id}/close`, 'POST', {}); toast('Event closed'); reload(); });
on('evdelete', async el => {
  if (!el.dataset.c) {
    el.dataset.c = '1'; el.textContent = 'Sure?';
    setTimeout(() => { if (el.dataset.c) { el.dataset.c = ''; el.textContent = 'Delete'; } }, 3000);
    return;
  }
  await api(`/api/mod/events/${el.dataset.id}`, 'DELETE', {});
  toast('Event deleted');
  reload();
});
on('evdiv', async el => { await api(`/api/mod/events/${el.dataset.id}/division`, 'POST', { division: el.value }); toast('District changed to ' + el.value); reload(); });
on('ffqueue', async el => { await api(`/api/mod/events/${el.dataset.id}/ffqueue`, 'POST', {}); toast('Draft skipped, random strategies assigned'); reload(); });
on('skipmatch', async el => { await api(`/api/mod/events/${el.dataset.id}/skipmatch`, 'POST', {}); toast('Match skipped to score'); reload(); });
on('champ', async () => {
  const r = await api('/api/mod/championship', 'POST', { startAt: new Date($('#cst').value).getTime() });
  toast(`Conferences created: Albany ${r.albany}, Kettering ${r.kettering}`);
  reload();
});
on('season', async () => { await api('/api/mod/season', 'POST', { name: $('#sn').value, game: $('#sg').value }); await refreshMe(); toast('New season started'); });
