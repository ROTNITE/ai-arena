// Read-only diagnostics for stored tournament configs. No migrations or repairs.
import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { dataDir } from '../apps/server/src/db/store.js';
import { tournamentSchema, type TournamentInput } from '../packages/shared/src/index.js';

const path = process.argv[2] ?? join(dataDir(), 'arena.sqlite');
if (!existsSync(path)) throw new Error('Database not found. Pass the actual SQLite path as the first argument.');
const db = new DatabaseSync(path, { readOnly: true });
try {
  db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=5000;');
  const rows = db.prepare('SELECT id, status, config FROM tournaments ORDER BY created_at DESC').all();
  let invalid = 0;
  for (const row of rows) {
    try {
      const raw = JSON.parse(String(row.config)) as TournamentInput;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('invalid config');
      // Match the existing Arena.config legacy speech policy on read.
      const fairness = raw.fairness ?? {};
      const legacyComments = fairness.commentsEnabled ?? (fairness.speechMode !== undefined || fairness.preset !== 'STRICT');
      const checked = tournamentSchema.safeParse({ ...raw, fairness: {
        ...fairness, commentsEnabled: legacyComments,
        speechMode: fairness.speechMode ?? (legacyComments ? 'DIALOGUE' : 'REPLAY_ONLY'),
      } });
      if (checked.success) continue;
      invalid++;
      console.log(JSON.stringify({ id: row.id, status: row.status,
        issues: checked.error.issues.map(issue => ({ path: issue.path.map(String).join('.'), code: issue.code })) }));
    } catch {
      invalid++;
      console.log(JSON.stringify({ id: row.id, status: row.status, issues: [{ path: 'config', code: 'INVALID_CONFIG_JSON_OR_SHAPE' }] }));
    }
  }
  console.log(JSON.stringify({ checked: rows.length, invalid }));
} finally {
  db.close();
}
