'use strict';
// Pure helpers for the step 4 data split (no Firebase in here, so they can be
// tested offline). The server does the real split itself in lib/state.js
// persistWorld; these mirror it for the preview and rollback scripts.
const ARCHIVED = new Set(['complete', 'cancelled']);

// docObj: the parsed /gamestate doc as it is today (pre-split).
// Returns what the first write after the deploy will store.
function splitDoc(docObj) {
  const hot = Object.assign({}, docObj);
  delete hot.users; delete hot.sessions; delete hot.history;
  const hotEv = {}, coldEv = {};
  for (const id in docObj.events || {}) {
    const ev = docObj.events[id];
    (ARCHIVED.has(ev && ev.status) ? coldEv : hotEv)[id] = ev;
  }
  hot.events = hotEv;
  const cold = { history: JSON.stringify(docObj.history || []), events: {} };
  for (const id in coldEv) cold.events[id] = JSON.stringify(coldEv[id]);
  return { hot: JSON.stringify(hot), cold };
}

// Rollback: fold /cold back into the hot doc. Any history the hot doc carries
// (written by old code after a code rollback) is kept, after the cold history.
// An event in both places keeps the hot copy (it is the newer one).
function unsplitDoc(hotRaw, cold) {
  let hot = {};
  try { hot = hotRaw ? JSON.parse(hotRaw) : {}; } catch (e) { throw new Error('/gamestate is not valid JSON, refusing to touch it'); }
  cold = cold || {};
  let coldHist = [];
  if (typeof cold.history === 'string') {
    const h = JSON.parse(cold.history);
    if (!Array.isArray(h)) throw new Error('/cold/history is not a list, refusing to touch it');
    coldHist = h;
  }
  const out = Object.assign({}, hot);
  out.history = coldHist.concat(Array.isArray(hot.history) ? hot.history : []);
  out.events = Object.assign({}, hot.events || {});
  let added = 0;
  for (const id in cold.events || {}) {
    if (out.events[id]) continue;
    out.events[id] = JSON.parse(cold.events[id]);
    added++;
  }
  return { raw: JSON.stringify(out), historyLen: out.history.length, eventsAdded: added };
}

// Reads a Firebase console export (the whole database as JSON).
function readExport(file) {
  const fs = require('fs');
  const all = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!all || typeof all !== 'object') throw new Error(file + ' is not a database export');
  return all;
}

const kb = n => (n / 1024).toFixed(1) + ' KB';

module.exports = { ARCHIVED, splitDoc, unsplitDoc, readExport, kb };
