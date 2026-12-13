#!/usr/bin/env node
'use strict';
// Step 4 preview: shows how big /gamestate is today and how big it will be
// after the data split, using a JSON EXPORT FILE only. It never connects to
// Firebase.
//
//   1. Firebase console > Realtime Database > three dots > Export JSON
//   2. node scripts/split-preview.js path/to/export.json
const { splitDoc, readExport, kb } = require('./data-split');

const file = process.argv[2];
if (!file) { console.error('usage: node scripts/split-preview.js <export.json>'); process.exit(1); }
const all = readExport(file);
if (all.cold) console.log('note: this export already has /cold, so it was taken after the split');
if (typeof all.gamestate !== 'string') { console.error('no /gamestate string in this export'); process.exit(1); }

const doc = JSON.parse(all.gamestate);
const { hot, cold } = splitDoc(doc);
const evIds = Object.keys(doc.events || {});
const coldIds = Object.keys(cold.events);
const coldBytes = cold.history.length + coldIds.reduce((n, id) => n + cold.events[id].length, 0);

console.log('/gamestate today:        ' + kb(all.gamestate.length));
console.log('/gamestate after split:  ' + kb(hot.length) + '  (this is what every phase tick uploads)');
console.log('/cold after split:       ' + kb(coldBytes) + '  (written once, then only when it changes)');
console.log('history rows moved:      ' + (doc.history || []).length);
console.log('events moved / kept:     ' + coldIds.length + ' / ' + (evIds.length - coldIds.length));
