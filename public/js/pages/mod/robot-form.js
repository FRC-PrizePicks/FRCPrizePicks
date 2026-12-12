// Moderator robot form: create or edit a robot, including the card image (resized in the browser before upload).
import { S } from '../../core/state.js';
import { $, app, esc } from '../../core/dom.js';
import { api } from '../../core/api.js';
import { robotImg } from '../../core/format.js';
import { TRAITS } from '../../data/constants.js';
import { pageHead } from '../../ui/page.js';
import { toast } from '../../ui/toast.js';

export async function robotForm(id) {
  let r = { number: '', name: '', rank: 'B', epa: 0, dp: 0, capacity: 0, location: '', rookie: '', traits: [] };
  if (id && id !== 'new') { const d = await api('/api/robots/' + id); r = d.robot; }
  S.page.img = undefined;
  S.page.rid = id && id !== 'new' ? id : null;
  const num = (n, l, v) => `<div><label for="f-${n}">${l}</label><input id="f-${n}" name="${n}" type="number" step="any" value="${esc(v)}"></div>`;
  const preview = src => `<img src="${src}" alt="Robot card preview" class="img-preview">`;
  app(`${pageHead(S.page.rid ? 'Edit robot ' + esc(r.number) : 'New robot')}<div class="card"><form id="rf">
    <div class="grid g3">${num('number', 'Team number', r.number)}<div><label for="f-name">Name (optional)</label><input id="f-name" name="name" value="${esc(r.name)}"></div>
    <div><label for="f-rank">Rank (sets price)</label><select id="f-rank" name="rank">${S.pub.ranks.map(x => `<option ${x.rank === r.rank ? 'selected' : ''} value="${x.rank}">${x.rank} · ${x.price.toLocaleString()} tokens</option>`).join('')}</select></div>
    ${num('epa', 'EPA', r.epa)}${num('dp', 'DP', r.dp)}${num('capacity', 'Capacity', r.capacity)}
    <div><label for="f-location">Operating location</label><input id="f-location" name="location" value="${esc(r.location)}"></div>${num('rookie', 'Rookie year', r.rookie)}</div>
    <label>Traits (stackable)</label><div class="checks">${S.pub.traits.map(t => `<label><input type="checkbox" name="t" value="${t}" ${r.traits.includes(t) ? 'checked' : ''}>${esc(TRAITS[t][0])}</label>`).join('')}</div>
    <label for="img">Robot card image</label><input type="file" id="img" accept="image/*"><div id="prev" class="mt">${S.page.rid && r.image ? preview(robotImg(r.id)) : ''}</div>
    <div class="row mt"><button class="primary">${S.page.rid ? 'Save changes' : 'Create robot'}</button><a href="#/mod" class="mute">Cancel</a></div></form></div>`, { enter: true });

  // TBA autofill: fills only the fields TBA knows; everything stays editable.
  // metaTeam/metaAuto track which team the name/location/rookie values belong
  // to and the exact autofilled text; stash keeps displaced values under their
  // team number so renumbering away and back restores them.
  const numIn = $('#f-number');
  numIn.insertAdjacentHTML('afterend', '<button type="button" id="tba" class="ghost sm">Lookup TBA</button><div class="meta small hint" id="tbahint" hidden>Auto-filled from The Blue Alliance — review before saving</div>');
  const META = ['name', 'location', 'rookie'], metaEl = k => $('#f-' + k);
  let metaTeam = S.page.rid ? +r.number : 0;
  const metaAuto = { name: String(r.name), location: String(r.location), rookie: String(r.rookie) };
  const stash = {}; // team number -> {field: inherited value} set aside by renumbering
  numIn.addEventListener('change', () => {
    const n = +numIn.value;
    if (metaTeam && n !== metaTeam) { // moving to a different team: set aside what can be restored later
      const keep = stash[metaTeam] = stash[metaTeam] || {};
      for (const k of META) {
        const e = metaEl(k);
        if (String(e.value) === metaAuto[k]) { keep[k] = metaAuto[k]; e.value = ''; }
        metaAuto[k] = null; // whatever remains is a manual value now
      }
      metaTeam = 0;
      $('#tbahint').hidden = true;
    }
    const back = stash[n]; // returning to a team: restore its values into still-empty fields
    if (back) {
      for (const k of META) {
        const e = metaEl(k);
        if (back[k] !== undefined && e.value === '') { e.value = back[k]; metaAuto[k] = back[k]; }
        else metaAuto[k] = null;
      }
      metaTeam = n;
      delete stash[n];
    }
  });
  $('#tba').onclick = async () => {
    const n = String(numIn.value).trim();
    if (!/^\d{1,5}$/.test(n)) { toast('Enter a valid team number first', true); return; }
    const btn = $('#tba'); btn.disabled = true; btn.textContent = 'Looking up…';
    try {
      const t = await api('/api/mod/robots/lookup?number=' + n);
      const tnum = +t.number || +n;
      if (t.number) numIn.value = t.number;
      for (const [k, v] of [['name', t.name], ['location', t.location], ['rookie', t.rookie || '']]) {
        const e = metaEl(k), s = v == null ? '' : String(v);
        if (s === '') continue; // TBA doesn't have it — keep whatever is already there
        if (e.value === '' || (metaAuto[k] !== null && String(e.value) === metaAuto[k])) e.value = s;
        metaAuto[k] = s;
      }
      metaTeam = tnum;
      $('#tbahint').hidden = false;
      toast('Filled from TBA');
    } catch (e) { toast(e.message, true); }
    btn.disabled = false; btn.textContent = 'Lookup TBA';
  };

  $('#img').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    const url = URL.createObjectURL(f), im = new Image();
    im.src = url;
    await im.decode();
    const k = Math.min(1, 800 / im.width), c = document.createElement('canvas');
    c.width = im.width * k; c.height = im.height * k;
    c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
    S.page.img = c.toDataURL(f.type === 'image/png' ? 'image/png' : 'image/jpeg', 0.88);
    $('#prev').innerHTML = preview(S.page.img);
    URL.revokeObjectURL(url);
  };

  $('#rf').onsubmit = async ev => {
    ev.preventDefault();
    const f = ev.target;
    const body = {
      number: f.number.value, name: f.name.value, rank: f.rank.value, epa: f.epa.value, dp: f.dp.value, capacity: f.capacity.value,
      location: f.location.value, rookie: f.rookie.value, traits: [...f.querySelectorAll('[name=t]:checked')].map(x => x.value)
    };
    if (S.page.img) body.image = S.page.img;
    try {
      if (S.page.rid) await api('/api/mod/robots/' + S.page.rid, 'PUT', body); else await api('/api/mod/robots', 'POST', body);
      S.imgv = Date.now();
      toast('Robot saved');
      location.hash = '#/mod';
    } catch (e) { toast(e.message, true); }
  };
}
