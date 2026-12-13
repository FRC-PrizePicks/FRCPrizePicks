# Isolated Firebase project for Preview deployments

Preview deployments currently share the production Firebase project (Auth +
RTDB + the global game lock). Until this is done, **no write/signup load
tests against preview URLs** — they create real accounts and contend on the
prod lock.

## 1. Create the project (Firebase console, ~10 min, Spark = free)

1. https://console.firebase.google.com → **Add project** → name e.g.
   `frcprizepicks-preview`. Disable Google Analytics (not needed).
2. **Build → Authentication → Get started** → enable **Email/Password**
   (the app uses Firebase Auth email+password; the synthetic
   `<username>@fpp.invalid` addresses never receive mail).
3. **Build → Realtime Database → Create Database** → choose the closest
   region to `iad1` (e.g. `us-central1`). Start in **locked mode** — the app
   uses the Admin SDK which bypasses rules, and `database.rules.json` already
   exists if you want to mirror it.
4. **Project settings → Service accounts → Generate new private key** →
   download the JSON (contains `project_id`, `client_email`,
   `private_key`).
5. Copy the **database URL** from the RTDB page
   (`https://<project>-default-rtdb.<region>.firebasedatabase.app`).

## 2. Point Preview env vars at it (Vercel CLI)

```sh
vercel env rm FIREBASE_PROJECT_ID preview -y
vercel env rm FIREBASE_CLIENT_EMAIL preview -y
vercel env rm FIREBASE_PRIVATE_KEY preview -y
vercel env rm FIREBASE_DATABASE_URL preview -y
printf '%s' '<project_id>'              | vercel env add FIREBASE_PROJECT_ID preview
printf '%s' '<client_email>'            | vercel env add FIREBASE_CLIENT_EMAIL preview
printf '%s' "$(cat key.json | jq -r .private_key | sed 's/$/\\n/' | tr -d '\n')" | vercel env add FIREBASE_PRIVATE_KEY preview
printf '%s' '<database_url>'            | vercel env add FIREBASE_DATABASE_URL preview
```

Notes:
- `FIREBASE_PRIVATE_KEY` must contain literal `\n` sequences —
  `lib/firebase.js` converts them to real newlines. Easiest: paste the key
  with `\n` escapes intact from the service-account JSON.
- Production env vars are untouched — prod keeps its own project.
- Redeploy any preview (`vercel deploy`) to pick up the new env.

## 3. Seed the preview DB

The game seeds robots on first boot (`seedRobots`), but a fresh DB also
needs a first user (the first signup becomes mod when `MOD_USERNAME` is
unset — `MOD_USERNAME` is already set for Preview, so sign up **as
`MOD_USERNAME`** to get the mod account, or set `MOD_USERNAME` to empty for
preview if you want the first account to be mod).

## 4. Verify isolation

```sh
node scripts/loadtest.js --probe --players 4 --seconds 10 \
  --base https://<new-preview>.vercel.app --bypass '<secret>'
```

Then check the prod RTDB `/locks/gamestate` and `/meta/rev` — they must not
move during the test.
