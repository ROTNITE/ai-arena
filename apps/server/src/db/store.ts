import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import type { SQLInputValue } from 'node:sqlite';

export const timestamp = () => new Date().toISOString();
export const json = (value: unknown) => JSON.stringify(value);
export const hash = (value: string) => createHash('sha256').update(value).digest('hex');
export const dataDir = () => process.env.AI_ARENA_DATA_DIR ||
  join(process.env.LOCALAPPDATA || process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'AI Arena');

const migration = `
CREATE TABLE providers(id TEXT PRIMARY KEY, name TEXT UNIQUE NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE participants(id TEXT PRIMARY KEY, provider_id TEXT NOT NULL REFERENCES providers(id), data TEXT NOT NULL, demo INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE tournaments(id TEXT PRIMARY KEY, status TEXT NOT NULL, config TEXT NOT NULL, config_hash TEXT NOT NULL, created_at TEXT NOT NULL, finished_at TEXT);
CREATE TABLE tournament_entrants(id TEXT PRIMARY KEY, tournament_id TEXT NOT NULL REFERENCES tournaments(id), participant_id TEXT NOT NULL REFERENCES participants(id), snapshot TEXT NOT NULL, seed_rank INTEGER NOT NULL, UNIQUE(tournament_id,participant_id));
CREATE TABLE rounds(id TEXT PRIMARY KEY, tournament_id TEXT NOT NULL REFERENCES tournaments(id), number INTEGER NOT NULL, label TEXT, UNIQUE(tournament_id,number));
CREATE TABLE matches(id TEXT PRIMARY KEY, tournament_id TEXT NOT NULL REFERENCES tournaments(id), round_id TEXT NOT NULL REFERENCES rounds(id), slot INTEGER NOT NULL,
  a TEXT REFERENCES tournament_entrants(id), b TEXT REFERENCES tournament_entrants(id), status TEXT NOT NULL, score_a REAL NOT NULL DEFAULT 0, score_b REAL NOT NULL DEFAULT 0, result TEXT, completed_at TEXT, UNIQUE(round_id,slot));
CREATE TABLE game_sessions(id TEXT PRIMARY KEY, match_id TEXT NOT NULL REFERENCES matches(id), game_index INTEGER NOT NULL, game_id TEXT NOT NULL,
  ruleset_version TEXT NOT NULL, adapter_version TEXT NOT NULL, seed TEXT NOT NULL, status TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0,
  initial_state TEXT NOT NULL, state TEXT NOT NULL, result TEXT, created_at TEXT NOT NULL, UNIQUE(match_id,game_index));
CREATE TABLE decisions(id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES game_sessions(id), revision INTEGER NOT NULL, actor TEXT NOT NULL REFERENCES tournament_entrants(id), packet TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL, copied_at TEXT, created_at TEXT NOT NULL);
CREATE UNIQUE INDEX active_decision ON decisions(session_id) WHERE status='OPEN';
CREATE TABLE response_attempts(id TEXT PRIMARY KEY, decision_id TEXT NOT NULL REFERENCES decisions(id), request_id TEXT NOT NULL UNIQUE,
  raw TEXT NOT NULL, action TEXT, say TEXT NOT NULL, code TEXT NOT NULL, outcome TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE game_events(id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES game_sessions(id), sequence INTEGER NOT NULL, actor TEXT NOT NULL REFERENCES tournament_entrants(id),
  payload TEXT NOT NULL, before_hash TEXT NOT NULL, after_hash TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(session_id,sequence));
CREATE TABLE state_snapshots(id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES game_sessions(id), revision INTEGER NOT NULL, state TEXT NOT NULL, hash TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(session_id,revision));
CREATE TABLE match_events(id TEXT PRIMARY KEY, match_id TEXT NOT NULL REFERENCES matches(id), type TEXT NOT NULL, payload TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE rating_events(id TEXT PRIMARY KEY, match_id TEXT NOT NULL REFERENCES matches(id), participant_id TEXT NOT NULL REFERENCES participants(id), game_id TEXT NOT NULL, ruleset TEXT NOT NULL,
  mode TEXT NOT NULL, score REAL NOT NULL, before_rating REAL NOT NULL, after_rating REAL NOT NULL, created_at TEXT NOT NULL, UNIQUE(match_id,participant_id,mode));
CREATE TABLE replay_markers(id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES game_sessions(id), sequence INTEGER NOT NULL, label TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE media_artifacts(id TEXT PRIMARY KEY, session_id TEXT REFERENCES game_sessions(id), kind TEXT NOT NULL, path TEXT NOT NULL, metadata TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE audit_log(id TEXT PRIMARY KEY, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL, action TEXT NOT NULL, payload TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE INDEX tournament_matches ON matches(tournament_id,status);
CREATE INDEX decision_history ON response_attempts(decision_id,created_at);
CREATE INDEX ratings_by_game ON rating_events(participant_id,game_id,ruleset,mode);
`;

export const schemaVersion = 7;
const migrations = [migration, `
CREATE TABLE participant_seeds(
  seed_key TEXT PRIMARY KEY,
  participant_id TEXT REFERENCES participants(id) ON DELETE SET NULL
);
`, `
CREATE TABLE desktop_traces (
  id TEXT PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  outcome TEXT NOT NULL,
  payload TEXT NOT NULL
);
CREATE INDEX desktop_traces_match ON desktop_traces(match_id);
`, `
ALTER TABLE rating_events ADD COLUMN effort_key TEXT NOT NULL DEFAULT '["auto",null]';
UPDATE rating_events SET effort_key=COALESCE((
  SELECT json_array(COALESCE(json_extract(e.snapshot,'$.effort.level'),json_extract(e.snapshot,'$.desktopEffort.level'),'auto'),
    COALESCE(json_extract(e.snapshot,'$.effort.custom'),json_extract(e.snapshot,'$.desktopEffort.custom')))
  FROM matches m JOIN tournament_entrants e ON e.tournament_id=m.tournament_id
  WHERE m.id=rating_events.match_id AND e.participant_id=rating_events.participant_id
), '["auto",null]');
CREATE INDEX rating_variant ON rating_events(participant_id,game_id,ruleset,mode,effort_key);
CREATE TABLE api_turns (
  id INTEGER PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES game_sessions(id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL,
  profile_id TEXT NOT NULL,
  prompt TEXT NOT NULL,
  answer TEXT NOT NULL
);
CREATE INDEX api_turns_session ON api_turns(session_id,actor_id,profile_id,id);
`, `
CREATE TABLE chess_clocks (
  session_id TEXT PRIMARY KEY REFERENCES game_sessions(id) ON DELETE CASCADE,
  control TEXT NOT NULL,
  white_ms INTEGER NOT NULL CHECK(white_ms>=0),
  black_ms INTEGER NOT NULL CHECK(black_ms>=0),
  seat INTEGER NOT NULL CHECK(seat IN (0,1)),
  running INTEGER NOT NULL CHECK(running IN (0,1)),
  started INTEGER NOT NULL CHECK(started IN (0,1)),
  anchor_ms INTEGER NOT NULL
);
CREATE INDEX chess_clocks_running ON chess_clocks(running);
`, `
ALTER TABLE chess_clocks ADD COLUMN delay_ms INTEGER NOT NULL DEFAULT 0 CHECK(delay_ms>=0);
`, `
CREATE TABLE cube_races (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('draft','preparing','running','completed','cancelled','interrupted')),
  payload TEXT NOT NULL CHECK(json_valid(payload))
);
CREATE INDEX cube_races_created ON cube_races(created_at DESC);
`];

export function openStore(path = join(dataDir(), 'arena.sqlite'), targetVersion = schemaVersion) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
  db.exec('BEGIN IMMEDIATE');
  try {
    const version = Number(db.prepare('PRAGMA user_version').get()?.user_version);
    if (version > targetVersion) throw new Error('База данных создана более новой версией AI Arena. Обновите приложение.');
    if (version === 0) db.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL, checksum TEXT NOT NULL);');
    for (const [index, sql] of migrations.slice(0, targetVersion).entries()) {
      const next = index + 1;
      if (next <= version) {
        if (db.prepare('SELECT checksum FROM schema_migrations WHERE version=?').get(next)?.checksum !== hash(sql)) {
          throw new Error('Контрольная сумма миграции SQLite не совпадает.');
        }
      } else {
        db.exec(sql);
        db.prepare('INSERT INTO schema_migrations VALUES (?,?,?)').run(next, timestamp(), hash(sql));
        db.exec('PRAGMA user_version=' + next);
      }
    }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); db.close(); throw error; }
  return {
    db, path,
    get: <T>(sql: string, ...params: SQLInputValue[]) => db.prepare(sql).get(...params) as T | undefined,
    all: <T>(sql: string, ...params: SQLInputValue[]) => db.prepare(sql).all(...params) as T[],
    run: (sql: string, ...params: SQLInputValue[]) => db.prepare(sql).run(...params),
    transaction<T>(work: () => T): T {
      db.exec('BEGIN IMMEDIATE');
      try { const value = work(); db.exec('COMMIT'); return value; }
      catch (error) { db.exec('ROLLBACK'); throw error; }
    },
  };
}

export type Store = ReturnType<typeof openStore>;
