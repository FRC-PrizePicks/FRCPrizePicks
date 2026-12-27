# FPP Fantasy

FRC fantasy esports game. Runs on **Vercel (Hobby)** as static files plus one
serverless function, with **Firebase Realtime Database** for state and
**Firebase Authentication** (email/password) for accounts. Everything stays on
free tiers — no Cloud Functions, Firestore, or billing required.

## Stack

- `public/` — the game client. Plain ES modules, no build step, no framework.
  Firebase JS SDK loaded from the CDN (`public/js/firebase.js`).
- `api/index.js` — single Vercel serverless function (CommonJS; `vercel.json` rewrites every `/api/*` path to it) that
  dispatches all `/api/*` routes.
- `lib/` — shared server code (not routable): `firebase.js` (Admin SDK init),
  `state.js` (RTDB lock + load/tick/persist), `game.js` (game logic + routes),
  `ranked.js` (ranked 2v2/3v3: parties, matchmaking, Elo), `music.js`,
  `discord.js`, `http.js`, `userio.js`, `validate.js`.
- Database: **Firebase Realtime Database**, accessed only from server code via
  the Admin SDK. The browser never writes to RTDB.
- Auth: **Firebase Auth**. Login is by username, mapped to a synthetic
  non-deliverable email (`<username>@fpp.invalid`); the client sends
  `Authorization: Bearer <ID token>` on every API call.

## Architecture notes

- The whole game document (robots, events, season, points, history) is stored
  as **one JSON string** at `/gamestate` — RTDB never sees the inner structure,
  so arrays and sparse objects survive intact.
- User profiles live at `/users/{uid}`; `/usernames/{lower}` is a uniqueness
  index reserved by transaction during signup.
- `/presence/{uid}` holds last-seen timestamps for the "active player" dot.
- There is no background tick anymore. Every API request acquires a short-lived
  RTDB lock (`/locks/gamestate`), loads the world, runs the same event tick the
  old `setInterval` ran, handles the route, and writes back only diffs. This
  preserves the old single-process semantics — match phases, finalizing,
  Discord pings and token awards all still happen exactly once.
- Discord webhook calls are **awaited** (3s timeout) before the response is
  sent, because serverless instances can freeze as soon as a response ends.

- **Ranked matches** are one-match events of type `ranked`, so they run on the
  same live engine as event matches. They are created by the tick when a queue
  can form two teams, hidden from event lists and history, and deleted 10
  minutes after they end. Ratings live on the profile (`/users/{uid}/ranked`);
  parties and the queue live in the game doc under `ranked.parties`.
- **Early start:** an event starts once every non-test entrant has voted, with
  at least 2 of them and 6 entrants in total (`earlyStart` in `lib/game.js`).

## RTDB layout

```
/gamestate            JSON string: { robots, events, season, seasons, points, history, seq, testSeq, ranked }
/users/{uid}          { username, email, division, tokens, inventory[], friends[], awards[], joined, mod, test, discord, ranked, createdAt }
/usernames/{lower}    uid  (uniqueness index — server-only)
/presence/{uid}       last-seen ms timestamp
/locks/gamestate      { holder, expires }  (mutex)
```

Security rules (`database.rules.json`): deny-all by default. Signed-in users
may **read** their own `/users/{uid}` node and the shared `/gamestate` doc;
nothing is client-writable. Deploy with `firebase deploy --only database`
(requires `firebase.json` + `database.rules.json`, both in this repo).

## One-time setup

1. **Firebase** (Spark plan is fine):
   - Create a project → add a **Web app** → copy the web config into
     `public/firebase-config.js`.
   - Enable **Authentication → Sign-in method → Email/Password**.
   - Create a **Realtime Database** (any region) → copy its URL.
   - Project settings → Service accounts → **Generate new private key** → put
     `project_id`, `client_email`, `private_key` into env vars (below).
2. **Vercel**: import the repo. Set env vars for Production, Preview and
   Development (see table). `public/` deploys as static files; `api/` becomes
   the function automatically.
3. **Deploy DB rules**: `firebase deploy --only database` (or paste
   `database.rules.json` into the RTDB rules editor).

## Environment variables

Env vars are managed **only in the Vercel dashboard** (Project → Settings →
Environment Variables) for Production, Preview and Development — there is no
`.env.example` in the repo. Required:

| Name | Purpose |
|---|---|
| `FIREBASE_PROJECT_ID` | service account project id |
| `FIREBASE_CLIENT_EMAIL` | service account client email |
| `FIREBASE_PRIVATE_KEY` | service account key; literal `\n` sequences are converted to real newlines |
| `FIREBASE_DATABASE_URL` | RTDB URL (`https://….firebasedatabase.app`) |
| `TIME_SCALE` | game clock multiplier (testing; default `1`) |
| `MOD_USERNAME` | username granted mod on signup (default: first account) |
| `DISCORD_WEBHOOK_URL` | Discord webhook for event/match notifications (unset = off) |
| `DISCORD_MENTION` | optional mention prefix, e.g. `@here` |
| `SITE_URL` | public URL used for links inside Discord notifications |
| `RANKED` | `1` opens ranked play. Set it for **Production only, after the ranked code is live there**, then redeploy. Previews share the live database, and older code would run a ranked match as a normal event |
| `SPOTIFY_PLAYLIST_URL` | Spotify share link (playlist, album or track) for the music player, which players turn on from the top bar (unset = player hidden) |
| `TBA_API_KEY` | The Blue Alliance API key for the mod robot-form team lookup (server-only; unset = lookup disabled) |

For local overrides, create a gitignored `.env` / `.env.local` — but prefer
`vercel env pull`, which writes `.env.local` from the project's Development
env vars automatically.

The public web config lives in `public/firebase-config.js` — it is not a
secret. The service-account values and Discord webhook are server-only and
must never be committed or shipped to `public/`.

## Local development

Requires **Node.js 18+** and the [Vercel CLI](https://vercel.com/docs/cli).

```sh
pnpm install
vercel link            # once, to attach the project (or `vercel` to create one)
vercel env pull        # writes .env.local from the project's env vars
vercel dev               # → http://localhost:3000
```

For local dev, point env vars at a **separate Firebase project or the RTDB/Auth
emulators** — never share the production database (state is cached per request
and the lock assumes one writer at a time; emulators avoid that entirely).

`test-smoke.js` runs the API against an in-memory fake Firebase — useful for
verifying changes without any Firebase project:

```sh
node test-smoke.js
```

`node test-ranked.js` covers ranked play and early-start votes the same way.

## Accounts & security

- Passwords are handled entirely by **Firebase Auth** (email/password). The
  game never sees or stores passwords.
- Login identifier is a **username**, mapped to `<username>@fpp.invalid` — a
  reserved, non-deliverable domain. Consequence: **there is no
  password-reset-by-email**; users must know their password (mod can delete
  test accounts; contact the mod for account recovery).
- API auth is `Authorization: Bearer <Firebase ID token>` verified server-side
  with `verifyIdToken()`. No cookies, no CSRF surface.
- Signup is server-side (`POST /api/signup`): the username index is reserved
  in an RTDB transaction **before** the Firebase Auth user is created, and
  any failure rolls back (releases the name, deletes the auth user).
- All RTDB writes go through the Admin SDK. Browser rules allow read-only
  access to your own user node and the shared game doc.

## Removed vs. old architecture

- `server.js`, `@libsql/client`, `hash-wasm` (Argon2id), `dotenv`, cookie
  sessions and the `sessions`/`user_auth` tables are gone.
- `/api/login` and `/api/logout` are gone — Firebase Auth owns sessions
  client-side (`signInWithEmailAndPassword`, `signOut`, persisted in the
  browser).
- `/api/register` is now `POST /api/signup` (same fields: `username`,
  `password`, `email`, `cart`).
- The 400 ms `setInterval` game tick is replaced by the per-request locked
  tick described above; the old "only one server instance" caveat is gone —
  the RTDB lock makes concurrent instances safe.

## Free-tier limits

- **Vercel Hobby**: serverless functions, 60 s max duration per request
  (bulk test-account creation is batched to fit).
- **Firebase Spark RTDB**: ~100 simultaneous connections and 1 GB stored /
  10 GB/month downloaded — fine for a small group of players; the game doc is
  a single JSON string so reads stay cheap, but very large `history` arrays
  will grow it over a long season.
