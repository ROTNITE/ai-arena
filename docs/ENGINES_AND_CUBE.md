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
