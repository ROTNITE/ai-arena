# Engine opponents and CUBIC speedsolve

## Playing against engines

In Play vs AI, select chess or Russian draughts, import the eight levels and choose one fixed profile.
The same profiles can enter a normal two-player match, round robin, Swiss or knockout.
Fully automatic matches work with engine/engine, engine/official API, engine/Arena Desktop.
For a mixed manual-web-chat match, use the normal response field for the language model and "Рассчитать ход" on the engine's turn.
Engine actions go through the existing authoritative rules, decision IDs and stale-revision checks; a manual response cannot impersonate an engine.
Engine calibration matches do not contaminate the LLM Elo ranking. Local engines are not LLMs and their effort is fixed.
Chess requires native Stockfish, using the existing verified installer scripts/windows-stockfish.ps1 on Windows,
or a compatible system Stockfish executable on Linux (AI_ARENA_STOCKFISH can point to it).
The UCI adapter sets Skill Level, a per-move time limit, Threads=1 and a bounded deadline.
Levels 1–5 also select legal non-search moves with a decreasing probability, so the weakest levels are not full-strength engines.
Russian draughts uses the Arena's Russian 8x8 move generator, iterative-deepening negamax/alpha-beta, material/position scoring,
capture extension, repetition and quiet-move rules. It runs in a worker with a bounded time and node budget.
It is an implementation of established algorithms, not a claim of equivalence to a championship draughts engine.
The 8 profiles are relative levels, not measured Lichess/FIDE Elo or a guarantee of a specific human rating.

| Level | Stockfish Skill | Draughts search depth cap | Search milliseconds | Random legal move probability |
|---|---:|---:|---:|---:|
| 1 Новичок | 0 | 1 | 60 | 85% |
| 2 Ученик | 0 | 2 | 90 | 52% |
| 3 Любитель | 2 | 3 | 150 | 25% |
| 4 Продвинутый | 5 | 4 | 250 | 10% |
| 5 Клубный игрок | 9 | 5 | 400 | 3% |
| 6 Эксперт | 13 | 7 | 650 | 0% |
| 7 Мастер | 17 | 9 | 1000 | 0% |
| 8 Максимум | 20 | 13 | 1800 | 0% |

Fullscreen is native when available, with an in-page fallback. The same board stays mounted; for a human move it retains legal selection and confirmation. Esc or the exit button returns to the match. Replay boards support the same view.

## Cube speedsolve

Use the Cube Rubik sidebar item or the shortcut in Tournaments. Choose 2–8 registered fixed models, a limit of 15–600 seconds,
Single or Average of 5. API providers require explicit billing consent. Import profiles beforehand. Only one cube race may own the automatic transports at once;
ordinary autoplay cannot run concurrently with it.
Each attempt has a shared start and an identical 22-turn scramble derived from a versioned seed. The seed is hidden until the end of a race;
its SHA-256 is available as a commitment. The supplied CUBIC engine (archive src/engine.js, MIT header) retains its exact discrete cubies
and perspective beveled-mesh rasterizer, adapted to ESM. The frontend renders and animates the accepted turns and has a full net and attempt playback.
The judge validates the complete response as a decision-bound JSON array of 1–80 standard outer face turns, applies it atomically,
and accepts a solved result only when all 54 stickers are uniform on their respective faces.
A model receives only the current facelets, remaining time and move allowance, not the scramble, seed, solution, other contestants or a solver.
Fresh chats are used for all requests, tools disabled. Per attempt there are at most 400 accepted moves and 24 requests.
Two invalid responses, exhaustion of the move/request budget, or the time limit give DNF.
Each attempt dispatches all models independently, waits for all lanes to finish, and only then begins the next round.
Times are measured by the server's monotonic clock and truncated to centiseconds, not by browser animation or the model's own claim.
Average of 5 removes best/worst; one DNF counts as the worst, two or more produce DNF. Tie-break: best single, then shared rank.
Infrastructure failures interrupt rather than rank the race; cancellation stops requests and persists the partial results.
The server checks the Desktop account identity, exact model and memory setting; an interactive provider challenge invalidates the race instead of advantaging one lane.
An interrupted server run is marked interrupted on restart. This discipline is separate from LLM Elo and pairwise tournament matches.
The digital format is WCA-inspired, not WCA-certified: random-move scrambles are not uniform WCA random-state scrambles,
inspection and physical timer penalties do not apply, and model/provider delivery latency is counted. Provider-side queues/rate limits cannot be removed by Arena.
A fresh server-side database migration v7 adds a dedicated cube-race table; normal SQLite backups include it. Prior game rules and saved games are unchanged.


## Cube Arena v2: fast response and pacing

New UI defaults: 4-turn scramble (level 2), Step-by-step, Single, 120 s active budget,
25 s per request, up to two simultaneous requests, 3 s between Desktop dispatches.
These defaults match the upstream Desktop gentle pacer (two text sends in flight, 3 s token refill).
The actual client version and provider may differ; do not disable their limits or use account failover.
Legacy saved races and callers without settings retain v1 scramble and common-clock semantics.
Eight scramble lengths: 2, 4, 6, 8, 12, 16, 22, 30 turns. Length is not a proven optimal distance.
Speedsolve accepts 1–30 turns per response; Step-by-step 1–5; Fewest Moves 1–80 and Single only.
Fewest counts every actual face turn (including a half-turn as one); equal counts share a place.
The model receives current facelets, its own recent turns, a target and hard request deadline,
and remaining active time. It is asked to return several sequential turns in one short reply,
not a complete long analysis. V2 accepts a bound MOVES line or strict JSON ACTION.
The example sequence is deliberately omitted. Repeated board states produce feedback.
One isolated Desktop chat per attempt is reused after successful responses; API context retains
the two latest accepted exchanges. Confirmed cancellation may require a fresh chat of the same model.
Models/effort are never substituted. A prompt cannot control an external model's internal reasoning.
Active time includes connection checks and provider response time; local queue, backoff and stop
cleanup are excluded. This is a v2 timing discipline, not directly comparable to v1 wall-clock results.
Each lane has a 5–120 s configurable request cap; after a confirmed stop, retry with a 1–3-turn prompt.
Three consecutive generation deadlines or exhaustion of active time produce DNF.
Rate limits are not model failures: honor provider Retry-After, use conservative bounded backoff
when absent, no automatic retry for a daily limit, and at most two retries per participant (at most one additional retry when Desktop has already retried a 429 internally).
Cooldowns are retained between races and restored from unexpired persisted lane diagnostics after a server restart; legacy exports without retry metadata cannot establish a reset time. Model-scoped limits do not block unrelated models; account/modality/unknown scopes pace Desktop
dispatch globally. Other in-flight lanes may finish. A persistent transport error excludes that lane
from subsequent attempts; the race retains all available results and does not award final ranks.
The scheduler cannot remove provider-side quotas, internal queues or verify real-world reasoning speed.
If Desktop reports its own pacing or automatic 429 retry and the request deadline expires, classify it as a transport issue, not model DNF, and do not stack another automatic send on top of it. Desktop busy/context recovery is limited to one attempt.
No provider credentials, hidden reasoning text, or response content are written to lane diagnostics.

### Saved cooldown preflight
If all selected contestants have an active saved Desktop cooldown, the start endpoint returns DESKTOP_COOLDOWN_ACTIVE and the race stays a draft. The draft UI shows the local reset timestamp and countdown; it does not automatically submit a request on expiry. Mixed rosters can still continue with available contestants, but incomplete races have no official ranks. A local admission denial is marked cached and copies the exact stored deadline, not a new rounded Retry-After. A genuine provider reset is not guaranteed merely because the saved deadline has elapsed.

A separate account-wide cooldown may be reconciled with newer evidence of an accepted text request for the same current Desktop account. The draft's Check availability action reads the local /api/usage evaluation bucket (positive remaining, valid reset, no newer recorded 429), or a subsequently dispatched and verified successful ordinary game request supplies evidence directly. No diagnostic generation request, automatic account switch or limit override is used. Model-specific, daily, modality and unknown restrictions are not cleared by this mechanism. Revalidation is recorded separately from immutable race history, and survives restart. On older clients without usage telemetry, a successful verified game request after the cooldown was observed can reconcile it.


## Solo practice and full-duration recording (cubic-solo-v1)
Select one participant in Cube Arena. The single-model session has no game-level total time, move or request budget; stored limitSeconds is null, and no competition rank is assigned. Each message still has a technical bound of 80 legal turns. The prompt uses elapsed time, exact facelets and recent applied moves, not a countdown. Native transport watchdogs and provider quotas still apply. A connection failure or three consecutive malformed replies interrupts the session rather than assigning a DNF; the operator can resume the saved position with a fresh isolated chat and the same model. Stop is always available. Resume requires the same roster and necessary API consent, and respects known cooldowns. No automatic retry of a long rate limit.
The server records elapsed wall time from the start of each attempt segment, including reasoning, queues and retries, and the timestamp of every accepted batch. Time while a stopped session is not running is excluded. Periodic checkpoints preserve the clock even during a silent request; a crash can lose up to the checkpoint interval of elapsed time. Real-time replay follows the full timeline including silent intervals and the final tail. Legacy exports lack that timeline. Existing competitive modes retain their limits and ranks.

The fullscreen view includes the model name, elapsed stopwatch and current progress/move count; independently hide or show the timer or position metadata. The cube stays visible and can be orbited. The saved recording has both a time scrubber and a move scrubber, and plays at 1× including all recorded waits.

The optional WebM export renders the full saved timeline at 1× using the existing browser MediaRecorder and WebM duration fixer: 1920×1080, 30 FPS, no title-card or artificial per-move delays, and the same independently configurable timer and position overlays. Keep the tab visible until the file is downloaded. Very long video files require sufficient browser memory/disk; the authoritative replay itself has no game-level duration cap and does not depend on the video export or an open browser.
