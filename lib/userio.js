'use strict';
// User profile <-> RTDB node conversion. RTDB drops empty arrays and nulls,
// so every read goes through normUser to restore the shape the game expects.
const ARRAY_FIELDS = ['inventory', 'friends', 'awards'];
const DEFAULTS = { email: '', division: '', tokens: 0, mod: false, test: false, discord: '' };

// /users/{uid} node -> in-memory user object (id = Firebase Auth uid string)
exports.normUser = (uid, node, lastSeen) => {
  const n = node || {};
  const u = Object.assign({ id: uid, lastSeen: lastSeen || 0 }, DEFAULTS, n);
  delete u.createdAt;
  if (!u.joined && n.createdAt) u.joined = Date.parse(n.createdAt) || 0;
  for (const k of ARRAY_FIELDS) if (!Array.isArray(u[k])) u[k] = [];
  return u;
};

// in-memory user -> /users/{uid} node
exports.userNode = u => {
  const node = {};
  for (const k in u) if (!['id', 'lastSeen', 'createdAt'].includes(k)) node[k] = u[k];
  node.createdAt = new Date(u.joined || Date.now()).toISOString();
  return node;
};

// stable JSON of the persisted profile fields (used for write-diffing)
exports.profileJSON = u => {
  const p = {};
  for (const k in u) if (!['id', 'lastSeen', 'createdAt'].includes(k)) p[k] = u[k];
  return JSON.stringify(p);
};
