# Replay export hotfix and stored tournament diagnostics

User verification of the preceding version: 156 unit tests, 119 integration tests (1 skipped), 11 browser tests passed; server/Vite build passed. Full TypeScript check failed on `Replay.tsx` because an obsolete `setData` reference remained after the spectator query change. The successful server build does not typecheck the web app and Vite transpiles TypeScript without checking types.

- `apps/web/src/pages/Replay.tsx`: refresh the existing spectator replay query after a successful export, so saved media entries come from the server rather than an optimistic fabricated timestamp. No changes to exports, stored state, rules or database migrations.
- `tests/e2e/arena.spec.ts`: require the saved WebM/MP4 link to appear after export and no error alert. Existing checks remain.
- `scripts/diagnose-tournaments.ts`: inspect persisted tournament configurations with the current schema and existing legacy speech normalization; read-only SQLite connection. Reports row IDs, statuses, schema field paths and issue codes only, not raw configuration, seeds, prompts or keys. It does not modify or delete data.

The user's production log contains HTTP 422 on `/api/v1/dashboard` and `/api/v1/matches` while `/api/v1/games`, `/api/v1/participants`, newly created custom matches and their spectator GETs succeed. Both failing reads parse stored tournament configurations. Exact cause remains unconfirmed without the HTTP response bodies and/or the read-only diagnostic output. Do not delete or reset the database or silently coerce invalid fields.

Run from the project root:

```powershell
node --import tsx scripts/diagnose-tournaments.ts
pnpm typecheck
pnpm build
pnpm test:e2e
```

The optional first argument of the diagnostic script is the actual SQLite path if the server uses a non-default data directory. Full checks are not available in the authoring environment without npm dependencies. The user log is evidence for the previous version only.
