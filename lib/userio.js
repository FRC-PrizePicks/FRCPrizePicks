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
  // deep-copy the arrays: callers may hand us a node shared with the
  // revision-gated /users cache, and game handlers mutate these in place —
  // a shallow copy would let a failed persist contaminate the cache
  for (const k of ARRAY_FIELDS) u[k] = Array.isArray(u[k]) ? JSON.parse(JSON.stringify(u[k])) : [];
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
