// Firebase client: Auth only (Realtime Database is server-side via Admin SDK).
// Loaded as ES modules from the Firebase CDN — no bundler, no npm client build.
import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js';
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut
} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js';
import { firebaseConfig } from '../firebase-config.js';

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);

// Resolves once Firebase has restored any persisted session.
export const authReady = new Promise(res => onAuthStateChanged(auth, () => res()));
export const onAuth = cb => onAuthStateChanged(auth, cb);

// Login is by username; Firebase needs an email, so we map to a synthetic
// address on a reserved, non-deliverable domain (matches lib/validate.js).
export const emailFor = username => String(username).trim().toLowerCase() + '@fpp.invalid';

export const getIdToken = async () => {
  const u = auth.currentUser;
  return u ? u.getIdToken() : null;
};

export const signIn = (username, password) =>
  signInWithEmailAndPassword(auth, emailFor(username), password);

export const signOutUser = () => signOut(auth);
