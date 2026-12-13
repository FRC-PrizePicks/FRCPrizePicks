# Phase 0 — performance findings

Baseline measurements for the 44-concurrent-player goal. No behavior changes:
this phase only adds instrumentation (`PERF_LOG=1`) and a load-test script.

## What was added

- `lib/state.js` — env-gated (`PERF_LOG=1`) instrumentation:
  - `PERF_LOCK` — one JSON line per locked request: `lockWait`, `load`, `tick`,
    `fn`, `persist` phase times, RTDB op count, total, route label, and on
    failure `err`/`why` (`lock-wait`, `worlddoc-retry`, `fenced`,
    `work-timeout`, `other`).
  - `PERF_READS` — per-minute rollup per instance: lock-free reads served,
    fallbacks by cause (`fbTick`, `fbUnseeded`, `fbUnknown`), unlocked RTDB op
    count, and payload sizes (`gamestate`, `users`, `presence` bytes).
  - `PERF_ERR` (`api/index.js`) — one line per request that throws, with path,
    status, and `why`. Distinguishes our 503s from platform kills.
- `scripts/loadtest.js` — N virtual players polling the same endpoints the
  client polls. Modes: `--probe` (no auth, zero writes — the only mode safe
  for production), `--signup` (creates accounts via `/api/signup` + Firebase
  Auth REST), `--token`.

## Baseline run

`node scripts/loadtest.js --base https://frcprizepicks.vercel.app --probe --players 44 --seconds 60`

Probe rotation per worker (~1.3 req/s each): `GET /api/public`,
`GET /api/me` (anon), `GET /api/events` (anon), `POST /api/signup` with an
invalid username — the last still runs a **full locked load→tick→persist
cycle** but writes nothing (validation fails before any mutation).

| endpoint | n | ok | p50 | p95 | p99 | statuses |
|---|---|---|---|---|---|---|
| GET /api/public | 81 | 81 | 63ms | 239ms | 1339ms | 200×81 |
| GET /api/me (anon) | 92 | 92 | 91ms | 292ms | 1236ms | 200×92 |
| GET /api/events (anon) | 103 | 0 | 81ms | 208ms | 316ms | 401×103 |
| POST /api/signup (invalid, locked) | 71 | 0 | **30001ms** | 30003ms | 30005ms | 400×21, 503×13, timeout×37 |
| **total** | 347 | 173 | | | | 5.8 req/s |

Single-worker control run (12s): the same invalid-signup locked request
completed in **~4.9s** with no contention.

## Findings

### H2 — lock throughput ceiling: **CONFIRMED, far worse than hypothesized**

One locked cycle costs **~5 seconds**, not the hypothesized 150–700ms. Global
locked throughput is therefore **~0.2 requests/second (~12/min)**. Under the
44-worker probe (~14 locked req/s offered), the lock saturated for the entire
60s: 37 requests exceeded the client's 30s timeout, 13 got explicit 503s, and
only 21 completed at all. p50 for locked requests was >30s.

The likely cost structure (to be confirmed by `PERF_LOCK` once `PERF_LOG=1`
is set on a deployment): ~8–10 sequential RTDB round trips per cycle
(lock txn, meta reads, gamestate download, users, presence, root update,
release txn) plus per-invocation Firebase Admin/RTDB connection setup on
cold instances. vercel.json sets no function `regions`, so functions run in
the default region while RTDB is `us-central1` — every sequential trip pays
cross-region latency, and there are many of them.

### H1 — tick stampede: **mechanism confirmed, magnitude unmeasured**

Code-verified: `tryRead` returns null whenever `game.needsTick()` is true, so
every poll during a due tick pays a full locked cycle. However the stampede
is bounded — the first locked request ticks and republishes `worldCache`,
after which `needsTick()` is false until the next phase boundary
(`matchDue`/`eventDue` in `lib/game.js`). Each phase boundary (queue→auto→
teleop→endgame→done, every ~20–90s at TIME_SCALE=1) can still produce a
burst of fallback requests, and at ~5s per locked cycle even a handful of
fallbacks saturates the lock for seconds. **Not measured live** — no event
was running during the baseline. Will be measured in Phase 1 against a real
or simulated event.

### H3 — region mismatch: **plausible contributor, second-order**

No `regions` key in `vercel.json` → Vercel default (`iad1`, US East).
RTDB host is `frcprizepicks-default-rtdb.firebaseio.com` (us-east-ish).
Even at ~20–40ms per round trip, ~10 sequential trips ≈ 200–400ms — real but
not the main term vs the observed ~5s. Per-op latency will be visible in
`PERF_LOCK` phase timings once enabled.

### H4 — polling for push-able data: **REFUTED for timers**

Countdowns are already client-side: the event view carries `now` (server
timestamp), the client stores `S.offset = v.now - Date.now()`, and `.cd`
elements tick locally via `setInterval` — zero requests/second for timers.
Live polling is the event view every ~2s (pulled to phase boundaries by
`nextPollAt`) plus `/api/me` every ~5s on non-event pages — real load, but
the killer is that polls *fall back to the locked path* when a tick is due,
not the poll rate itself.

### H5 — mod page fan-out: **confirmed by code, partially fixed**

One mod-page visit fires `/api/public` + 8× `GET /api/events?division=`
(Promise.all) + `GET /api/mod/test-accounts`. The test-account list was moved
off the lock in #9; the division events calls are lock-free reads unless a
tick is due. Mod *writes* still take the lock — fine at mod frequency.

### H6 — `fetchWorldDoc` retry-exhaustion 503: **plausible, unmeasured**

The recheck loop 503s only if `meta/rev` moves during the gamestate download
(i.e., a writer commits mid-read). Needs write churn to trigger; the probe's
invalid signups never wrote, so untested. `PERF_ERR`/`why=worlddoc-retry`
will catch it in production once enabled.

### H7 — gamestate size: **tracked, not yet a problem**

`/api/public` payload is 6.4KB (a subset). Actual `/gamestate` string size,
`/users` tree, and `/presence` sizes are now recorded by `PERF_READS`
(`sizes.*`) — check Runtime Logs after enabling `PERF_LOG`.

## Client call inventory

| page | endpoints | frequency | locked? |
|---|---|---|---|
| event (live) | `GET /api/events/:id` | ~2s, pulled to phase ends | lock-free unless `needsTick()` |
| event (idle) | `GET /api/events/:id` | ~5s | lock-free |
| home | `GET /api/events?division=` + `GET /api/district/:div` | every 3s (2 calls) | lock-free unless tick due |
| other pages | `GET /api/me` | every 5s | lock-free |
| all authed reqs | `POST /presence` implicit via `touchPresence` | ≤1/5s per user per instance | unlocked, fire-and-forget |
| event actions | `POST /api/events/:id/{strategy,climb,pick,respond,skip,lineup}` | per user action | **locked** |
| signup/shop/friends/profile | `POST /api/signup`, `/api/shop/buy`, `/api/friends`, `/api/me/*` | per action | **locked** |
| mod page visit | `/api/public` + 8× `/api/events?division=` + `/api/mod/test-accounts` | per visit | all lock-free now |
| mod actions | `POST/PUT/DELETE /api/mod/*` | per action | **locked** (except lookup/create/list) |

## Implications for Phase 1

1. The dominant cost is the **locked cycle itself (~5s)** — ~8–10 sequential
   RTDB round trips plus per-invocation Admin SDK/RTDB setup. Trimming round
   trips inside the lock (Phase 1.5) and region alignment (1.2) attack this
   directly; Phase 2's group commit amortizes one cycle across ~25 writes.
2. `acquireLock`'s 200–400ms retry sleep is minor next to 5s cycles, but
   still worth shortening (1.4).
3. H1 means live events will be *worse* than this baseline — every phase
   boundary produces fallback bursts on top of write traffic.
4. To get server-side phase numbers, set `PERF_LOG=1` in Vercel env
   (Production + Preview) and re-run the probe against a preview deploy;
   `PERF_LOCK` lines will show exactly where the ~5s goes.

---

## Phase 1 update — root cause found and fixed

The "~4.9s uncontended locked cycle" from Phase 0 was a misread: warm locked
cycles are **~150–215ms** (lockWait ~32–60ms, load ~90ms, persist ~0.1ms,
~5 RTDB ops; gamestate 5.6KB, users 695B, presence 136B). The real defect was
invisible until lock-release diagnostics were added.

### Root cause: releases never reached the server

`@firebase/database`'s `runTransaction` evaluates the update function against
the **local event cache first** and aborts instantly when it returns
`undefined` — no server round trip. Nothing keeps a listener on
`locks/gamestate`, so the local cache is almost always empty (`cur=null`).
`releaseLock` returned `undefined` for `cur=null`, so **every release that
hit a cold cache aborted locally and never deleted the lock** — the holder
then sat on the lock until TTL expiry while every waiter 503'd. Same trap in
`startHeartbeat` (silent renew failures on long requests).

Proof: `PERF_LOCK` showed `rel=aborted, relSaw="null"` while a `get()`
immediately before the transaction saw our own node (`h:true, t:true`).
263/263 releases aborted before the fix; **263/263 committed after**.

Fix (`42292d1`): return `null` (a value, not `undefined`) when local `cur`
is absent so the transaction proceeds to the server, which re-runs the
update fn against authoritative data — delete if the token matches, abort
otherwise. Heartbeat returns an already-expired placeholder on cold cache
for the same reason.

### Phase 1 changes (all on `perf/phase-1`)

- Bounded every external call inside the lock (`withTimeout` ~8s on Auth +
  RTDB calls in `provisionUser`, audit paths in `handleApi`, `readBody`,
  robot-image fetch); stage markers report where a stall happened.
- Tick single-flight in `tryRead`.
- Lock retry 75–225ms jittered; `LOCK_TTL` 30s→12s, `LOCK_HB` 10s→4s,
  `LOCK_WAIT` 9s→13s (wait budget > TTL so one orphan is ridden out).
- Trusted locked-path `loadWorld`/`fetchWorldDoc` (skip rev/wrev rechecks
  under lock; keep urev recheck — provisioning is unlocked).
- Lock release: inline retry + persistent background retry + the
  local-cache fix above.

### Before / after — 44 workers × 60s probe (preview, shared prod RTDB)

| | before (main/phase-0) | after (perf/phase-1) |
|---|---|---|
| 503s | 11–16 per run | **0** |
| client timeouts (ERR) | 12–37 | **0** |
| locked reqs | p50 >30s / 503 | p50 215ms, p95 740ms |
| releases committed | ~0% (silent local aborts) | **100% (263/263)** |

Note: probe "signup" traffic is invalid-credential POSTs that still run a
full locked cycle (auth verify + reject) — p50 6.7s is queue depth behind
44 simultaneous locked requests at ~180ms/cycle, not a regression. Phase 2
group commit is what collapses that queue.

## Isolated-DB load test (RTDB + Auth emulators, TIME_SCALE=60)

Setup: firebase emulators (database :9000, auth :9099, project
frcprizepicks-emu), app served locally on :3101, 44 workers, 70-75s runs.

Run A (event started mid-run -> live tick storm at 60x):
- GET /api/events/:id  n=1672  p50=5ms   p95=63ms  p99=107ms  0 errors
- GET /api/me           n=660   p50=5ms   p95=57ms  p99=99ms   0 errors
- 44 signups            p50=31ms p95=58ms  0x503

Run B (44 event-join writes burst + 44 signups):
- setup/event-signup    n=44    p50=5ms   p95=19ms  p99=23ms   28x200,16x400(cap)
- setup/signup          n=44    p50=27ms  p95=54ms  0x503
- reads during live event: p95 <= 90ms, 0x503

PERF_LOCK on emulator: locked cycle ~3-8ms (ops 5-6, load ~1-3ms),
lockWait ~0-2ms, rel=committed on every cycle.

Extrapolation to prod RTDB (~15-25ms/op, measured ~150-215ms/cycle):
the same 44-write burst serializes to ~7-9s for the last waiter — under
the 13s lock budget (0x503 expected) but p99 ~8s > 3s target. Phase 2
group commit collapses it to ~1-2 cycles.
