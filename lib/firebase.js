'use strict';
// Firebase Admin SDK, initialized lazily once per function instance.
// Env: FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY
// (literal \n sequences are converted to real newlines), FIREBASE_DATABASE_URL.
let app = null, _auth = null, _db = null;

function init() {
  if (app) return;
  const { initializeApp, cert } = require('firebase-admin/app');
  const { getAuth } = require('firebase-admin/auth');
  const { getDatabase } = require('firebase-admin/database');
  const privateKey = String(process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n');
  app = initializeApp({
    credential: cert({
      projectId: process.env.FIREBASE_PROJECT_ID,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
      privateKey
    }),
    databaseURL: process.env.FIREBASE_DATABASE_URL || undefined
  });
  _auth = getAuth(app);
  _db = getDatabase(app);
}

exports.auth = () => { init(); return _auth; };
exports.db = () => { init(); return _db; };
