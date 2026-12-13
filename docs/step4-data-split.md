# Step 4: moving history and finished events out of /gamestate

## What changes

Before this change, `/gamestate` is one JSON string holding everything: robots,
every event ever run (finished ones too), and the full per-player match
history. Every locked write, including each match phase tick, re-uploads that
whole string, and the string only ever grows.

After this change:

| Path | Holds | Written |
| --- | --- | --- |
| `/gamestate` | robots, live and upcoming events, season, points, seq | every locked write that changes it |
| `/cold/history` | the per-player match history (JSON string) | only when a match is scored |
| `/cold/events/{id}` | one finished event, `complete` or `cancelled` (JSON string) | when an event finishes, or is edited/deleted after |
| `/meta/crev` | counter, bumped whenever anything under `/cold` changes | with the cold write |
| `/meta/cgen` | random id written with every cold write; servers cache `/cold` by it | with the cold write |

Servers cache `/cold` and only download it again when `/meta/cgen` changes (a random id, so even importing an old backup can't make a server reuse a stale copy), so a
normal locked turn reads and writes much less.

## The switch: COLD_SPLIT=1

The split is **off by default**. Without `COLD_SPLIT=1` in the environment the
server keeps `/gamestate` whole, exactly as before, and writes nothing under
`/cold`. This matters because preview deploys use the live database: a preview
built from this branch will not touch the data layout.

When `COLD_SPLIT=1` is set, the first locked write after that (any action: a
pick, a signup, a phase tick) sees history and finished events still inside
`/gamestate`, moves them to `/cold`, and shrinks `/gamestate`, all in **one
atomic multi-path update**. Either all of it lands or none of it does.

Once the database is split, it stays split even if the switch is removed
later. Use the rollback below to undo it.

## Turning it on: BACK UP FIRST

1. Deploy this code with the switch off and check the site works as normal.
2. Pick a moment with **no event running** (nobody mid-match).
3. Firebase console > Realtime Database > Data tab > three dots menu >
   **Export JSON**. Save the file somewhere safe and note the time.
4. Optional, offline only: see what the split will do to that backup.

   ```
   node scripts/split-preview.js path/to/export.json
   ```

   This reads the file only. It never connects to Firebase.
5. Set `COLD_SPLIT=1` in Vercel for **Production only** (never Preview), then
   redeploy production. The first action anyone takes does the split.
6. Check: in the console, `/cold/history` and `/cold/events` exist and
   `/gamestate` is smaller. Open an old finished event and a player profile in
   the site: both should still show their history.

## Rolling back

Code from before this change does not know about `/cold`. If it runs against a
split database, finished events and history look missing (they are not lost,
they are under `/cold`), and new history it writes goes back into `/gamestate`.

Pick one:

- **Restore the backup** from step 3 (Firebase console > Import JSON). Simple,
  but anything that happened after the backup is lost.
- **Fold `/cold` back in** with the rollback script. First remove `COLD_SPLIT`
  from Vercel (or put the old code back) and redeploy, so nothing splits it
  again, then run:

  ```
  # 1. take a fresh JSON export first
  # 2. dry run: prints sizes, writes nothing
  FIREBASE_PROJECT_ID=... FIREBASE_CLIENT_EMAIL=... FIREBASE_PRIVATE_KEY=... \
  FIREBASE_DATABASE_URL=... node scripts/unsplit-gamestate.js
  # 3. same command with --apply to actually write
  ```

  It takes the same lock the server uses and writes in one atomic update. Any
  history the old code added in the meantime is kept.

  There is also an offline mode that turns an export into a restored export
  file, without touching Firebase:

  ```
  node scripts/unsplit-gamestate.js --file export.json --out restored.json
  ```

## Tests

`node test-scale.js` (the step 4 section) and `node test-split.js` cover the
split, the migration and the rollback helpers against an in-memory fake
database only. Nothing here has been run against real Firebase.
