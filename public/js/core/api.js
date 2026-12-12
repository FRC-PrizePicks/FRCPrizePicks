// Thin JSON client for the /api/* routes. Attaches the Firebase ID token as a
// Bearer header and throws Error(message) on any non-2xx response.
import { getIdToken } from '../firebase.js';

export async function api(path, method = 'GET', body) {
  const token = await getIdToken();
  const r = await fetch(path, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: 'Bearer ' + token } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const t = await r.text();
  let j = null;
  try { j = t ? JSON.parse(t) : null; } catch (e) { /* non-JSON body */ }
  if (!r.ok) {
    if (r.status === 401 && path !== '/api/me' && path !== '/api/signup' && path !== '/api/ping' && path !== '/api/public') {
      location.hash = '#/login'; // session expired or account removed
    }
    throw new Error((j && j.error) || 'Error ' + r.status);
  }
  return j;
}
