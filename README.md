# FPP Fantasy

FRC fantasy esports game. Runs fully locally — a small Node backend serves
`index.html` and a `/api/*` JSON API, with all state in a local SQLite file
(`game.db`). No external services required.

When you want multiplayer again, run the server on an always-on host and
point the database env vars at a hosted libSQL-compatible database — the
same code works unchanged.

## Stack

- `server.js` — Node `http` server: serves `index.html`, handles all `/api/*`
  routes, Argon2id password hashing (`hash-wasm`), session cookies
- `index.html` — the entire game client (single file, no build step)
- Database — SQLite via `@libsql/client`. Local `file:./game.db` by default;
  set `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN` to any hosted
  libSQL-compatible DB when you want shared state. Same code, just
  different env vars.

## Local dev

Requires **Node.js 18+**. No database setup needed for local play.

```sh
git clone https://github.com/Bhanu-Vanukuri/FRCPrizePicks.git
cd FRCPrizePicks
npm install
npm start          # → http://localhost:3000
```

With no `.env` file, the server creates a local `./game.db` SQLite file
automatically and seeds the robot roster on first boot. Open
http://localhost:3000, register an account — **the first account you
create becomes the moderator** (see `/mod` in the app). That's it.

To run again later: `npm start` from the repo folder. Delete `game.db`
to wipe all local accounts and game state.

### Optional: `.env`

Copy `.env.example` to `.env` to customize. Useful vars:

| Var | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP listen port |
| `TIME_SCALE` | `1` | Game clock multiplier — `<1` slows all match/selection timers for testing |
| `MOD_USERNAME` | first account | Username that gets mod on register |
| `TURSO_DATABASE_URL` + `TURSO_AUTH_TOKEN` | `file:./game.db` | Point at a hosted DB instead of the local file |
| `DISCORD_WEBHOOK_URL` | off | Discord webhook for event/match/strategy pings |
| `DISCORD_MENTION` | off | Optional mention prefix, e.g. `@here` |
| `SITE_URL` | — | Public URL used for links inside Discord notifications |

**Hosted DB caution:** if you point local dev at a shared DB, use a *separate
dev database* — never the production one. The server caches all users and
game state in memory, so two running servers on the same DB will clobber
each other's writes.

### Test accounts

Moderators can bulk-create test accounts (password `test1234`) and sign
them up to events from the **Moderator** page — handy for testing full
events without real players.

## Multiplayer later (optional)

Local play needs nothing here. When you're ready for shared state again:

1. Run the server on an always-on host (any Node host — a VM, Railway, Fly,
   etc.). **Do not use GitHub Pages** — it's static-only and can't run the
   server.
2. Set `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN` to any hosted
   libSQL-compatible database, or just leave them unset and the server uses
   a local `game.db` on the host's disk.

The schema (`users`, `user_auth`, `sessions`, `gamestate`) is created
automatically on first boot — no migrations to run.

## Accounts & security

- Passwords hashed with **Argon2id** (PHC-encoded, random 16-byte salt) — never
  stored or logged in plaintext.
- All SQL is parameterized; unique-constraint violations return safe,
  non-revealing errors (`Invalid username or password`).
- Sessions: 192-bit random tokens in the `sessions` table, 30-day expiry,
  `HttpOnly; SameSite=Lax` cookie.
- Schema runs with `PRAGMA foreign_keys = ON` (cascade deletes) and WAL journal
  mode where supported.

## Env vars

See `.env.example`. Summary:

| Var | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP listen port |
| `TIME_SCALE` | `1` | Game clock multiplier (testing) |
| `MOD_USERNAME` | first account | Username granted mod on register |
| `TURSO_DATABASE_URL` | `file:./game.db` | Optional hosted DB URL (`libsql://...`) — unset = local file |
| `TURSO_AUTH_TOKEN` | — | Hosted DB auth token (not needed for `file:`) |
| `DISCORD_WEBHOOK_URL` | — | Discord webhook for match/event notifications (unset = off) |
| `DISCORD_MENTION` | — | Optional mention prepended to notifications, e.g. `@here` |
| `SITE_URL` | — | Public URL used for event links in notifications |
