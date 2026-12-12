// Thin JSON client for the /api/* routes. Throws Error(message) on any non-2xx response.
export async function api(path, method = 'GET', body) {
  const r = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined
  });
  const t = await r.text();
  let j = null;
  try { j = t ? JSON.parse(t) : null; } catch (e) { /* non-JSON body */ }
  if (!r.ok) throw new Error((j && j.error) || 'Error ' + r.status);
  return j;
}
