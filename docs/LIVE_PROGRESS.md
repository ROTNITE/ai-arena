# Live puzzle progress (33-game base)

## Findings
- Playwright trace confirms the native closed `.chat-catalogue` details contains its correctly labelled `Площадка` select in the DOM. The manual participant form does not. The original page-wide `getByLabel(...).toHaveCount(0)` tests the wrong scope after the earlier native-disclosure change. The replacement checks absence inside the manual form and hidden visibility inside the separate catalogue. The remaining create/edit/archive/delete assertions are unchanged.
- 2048, Wordle, Sokoban, Bulls and Cows, Mastermind, Sudoku and Nonogram intentionally kept the opponents' progress out of their public/actor view. The old match and replay renderers incorrectly reused that redacted view for the operator's visual display.

## Design
- `defineGame` supports an opt-in `spectatorView` and `getSpectatorState`. Only seven game engines opt in. Each explicitly projects committed, already-accepted moves/solutions; unknown secret words/codes are still omitted before the normal reveal. Other games (especially hidden cards, fleet positions, Stratego ranks and simultaneous pending choices) retain existing views.
- Local UI uses `GET /api/v1/matches/:id?view=spectator` (separate `session.spectatorBoard`) and `GET /api/v1/replays/:id?view=spectator` (separate `spectatorFrames` keyed by revision). These responses are `Cache-Control: no-store`. Ordinary match/public-session/replay GETs and JSON export keep their redacted shape. This is not an authentication boundary: the arena is a local operator application; any local client that requests the spectator view may see the accepted puzzle progress. Never send viewer responses to the competing models.
- Replay projections are derived from per-revision saved snapshots, with stored snapshot hash checks, not the current/final game state. If a snapshot is missing or fails its hash check, the original redacted replay frame is used. The existing game events, state hashes, ruleset versions, database migrations, model protocol and result logic are unchanged. Existing compatible saved games can show progress without replaying model requests.
- Match view refreshes its spectator DTO after manual commands and the existing autoplay board tick. Replay and video renderer use the same projected board. The ordinary JSON export is explicitly loaded via the original public endpoint.
- 2048 has both live boards, move counts, actual scores, largest tile, distinct tile colors and turn border. Wordle shows individual letters, feedback colors and independent histories. Sokoban displays both positions and goal progress. Sudoku and Nonogram display each accepted submission rather than fabricated per-cell reasoning. Bulls/Mastermind display recent guesses and exact/partial feedback; RPS and quiz continue to reveal paired choices only after resolution. These visualizations update after accepted actions, not during text generation.

## Changed files
- `packages/core/src/game.ts`, `games/puzzles.ts`, `games/deduction.ts`: optional view and allowlisted projections.
- `apps/server/src/services/arena.ts`, `apps/server/src/api.ts`: explicit spectator DTOs and reconstruction.
- `apps/web/src/games/ExtendedBoard.tsx`, `apps/web/src/pages/Match.tsx`, `apps/web/src/pages/Replay.tsx`: board visualization and viewer transport.
- `tests/unit/extended-games.test.ts`, `tests/integration/arena.test.ts`, `tests/e2e/arena.spec.ts`: projection privacy, revision and browser tests, scope fix.
- This document.

## Verification and limits
- Isolated engine harness (temporary Zod and assertion stubs, not actual Vitest): 35 directed tests passed (3 new), 75 deterministic terminal simulations passed. The real Zod validation is not covered by this run.
- TypeScript syntax transpilation: 93 source files, no syntax diagnostics. This is not a full typecheck.
- Seven updated SVGs were generated using the real board components with a temporary JSX renderer and actual game states; initial and accepted-move markup differed in every scenario. 2048 score/tiles and Wordle guesses explicitly checked; SVGs rasterized and visually inspected. The static preview is not a browser E2E screenshot. Chromium headless screenshot attempt timed out.
- Native pnpm / dependency installation unavailable in this environment (npm DNS resolution fails); full typecheck, Vitest, Fastify integration and Playwright were not run here. The prior user log confirmed 8/9 E2E scenarios on the 33-game base, not on this patch. Two new E2E scenarios bring expected count to 11; run all checks after extracting over the current project.
- No new games or win-probability estimators were added in this bugfix. No changes to model transport or user databases.
