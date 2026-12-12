# FPP Fantasy

FRC fantasy esports game. Runs fully locally — a small Node backend serves
the `public/` client and a `/api/*` JSON API, with all state in a local SQLite file
(`game.db`). No external services required.

When you want multiplayer again, run the server on an always-on host and
point the database env vars at a hosted libSQL-compatible database — the
same code works unchanged.

## Stack

- `server.js`: Node `http` server. Serves the client from `public/`, handles all
  `/api/*` routes, Argon2id password hashing (`hash-wasm`), session cookies
- `public/`: the game client. Plain ES modules, no build step
- Database: SQLite via `@libsql/client`. Local `file:./game.db` by default;
  set `DB_URL` / `DB_AUTH_TOKEN` to any hosted
  libSQL-compatible DB when you want shared state. Same code, just
  different env vars.

## Client structure

```
public/
  index.html          shell: top bar, rail, tab bar, loading screen
  css/                tokens, base, shell, components, robot, match, loader
  fonts/              Big Shoulders Display + Hanken Grotesk (OFL, self-hosted)
  assets/mark.svg     FPP mark / favicon
  audio/              FRC match sound files
  js/
    main.js           boot
    router.js         hash router
    core/             state, api, dom, actions (data-act delegation), format
    data/             rules tables (traits, strategies, statuses)
    ui/               nav, robot plate, toast, modal, loader, icons
    audio/            match sound playback + phase tracker
    live/             polling and countdown loop
    pages/            shop, auth, home, robot, profile, districts, rules
      event/          signup, match, schedule, selection, playoffs, result
      mod/            moderator page, alliance editor, robot form, actions
```

Design rules live in `DESIGN.md` (the Anodize system) and product context in
`PRODUCT.md`.

## Match sounds

Players who are signed up for an event hear the FRC field sounds from
`public/audio/` while they watch it:

| Moment | File |
|---|---|
| Match start (auto begins) | `frc-start-sound.mp3` |
| Auto end | `frc-sonar.mp3` |
| Teleop start | `frc-resume.mp3` |
| Endgame | `frc-warning.mp3` |
| Match end | `frc-end.mp3` |

The teleop sound waits for the auto-end sound to finish so they don't overlap.
Browsers block audio until the first tap, and there is a mute toggle in the
top bar. To swap a sound, replace the file or change its name in
`public/js/audio/synth.js`.

## Local dev

Requires **Node.js 18+**. No database setup needed for local play.

```sh
git clone https://github.com/Bhanu-Vanukuri/FRCPrizePicks.git
cd FRCPrizePicks
pnpm install
pnpm start          # → http://localhost:3000
```

With no `.env` file, the server creates a local `./game.db` SQLite file
automatically and seeds the robot roster on first boot. Open
http://localhost:3000, register an account — **the first account you
create becomes the moderator** (see `/mod` in the app). That's it.

To run again later: `pnpm start` from the repo folder. Delete `game.db`
to wipe all local accounts and game state.

### Optional: `.env`

Copy `.env.example` to `.env` to customize. Useful vars:

| Var | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP listen port |
| `TIME_SCALE` | `1` | Game clock multiplier — `<1` slows all match/selection timers for testing |
| `MOD_USERNAME` | first account | Username that gets mod on register |
| `DB_URL` + `DB_AUTH_TOKEN` | `file:./game.db` | Point at a hosted DB instead of the local file |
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
2. Set `DB_URL` / `DB_AUTH_TOKEN` to any hosted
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
| `DB_URL` | `file:./game.db` | Optional hosted DB URL (`libsql://...`) — unset = local file |
| `DB_AUTH_TOKEN` | — | Hosted DB auth token (not needed for `file:`) |
| `DISCORD_WEBHOOK_URL` | — | Discord webhook for match/event notifications (unset = off) |
| `DISCORD_MENTION` | — | Optional mention prepended to notifications, e.g. `@here` |
| `SITE_URL` | — | Public URL used for event links in notifications |
