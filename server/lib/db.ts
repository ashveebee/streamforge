import { chmodSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from '../config.js';

/**
 * SQLite database for settings managed from the UI. Uses Node's built-in
 * `node:sqlite`, so there is no native module to compile per architecture.
 *
 * The file holds API keys, so the directory and file are owner-only.
 */
const dir = path.resolve(config.dataDir);
mkdirSync(dir, { recursive: true, mode: 0o700 });

export const dbPath = path.join(dir, 'streamforge.db');
export const db = new DatabaseSync(dbPath);
try {
  chmodSync(dbPath, 0o600);
} catch {
  // Best effort (e.g. filesystems without POSIX permissions).
}

db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');

/** Ordered migrations; PRAGMA user_version records how many have run. */
const migrations = [
  `CREATE TABLE service_settings (
     service    TEXT PRIMARY KEY,
     data       TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     updated_by TEXT
   )`,
  // App-wide preferences (enabled services, auto-import options, …) as JSON.
  `CREATE TABLE app_settings (
     key        TEXT PRIMARY KEY,
     data       TEXT NOT NULL,
     updated_at TEXT NOT NULL
   )`,
  // Playback history recorded from Jellyfin sessions (see services/playStats.ts).
  `CREATE TABLE plays (
     id          TEXT PRIMARY KEY,
     user_id     TEXT,
     user_name   TEXT,
     item_id     TEXT,
     title       TEXT NOT NULL,
     series      TEXT,
     type        TEXT,
     client      TEXT,
     device      TEXT,
     method      TEXT NOT NULL,
     started_at  INTEGER NOT NULL,
     last_seen   INTEGER NOT NULL,
     watched_ms  INTEGER NOT NULL DEFAULT 0
   );
   CREATE INDEX plays_started ON plays(started_at);`,
  // Disk usage samples for the storage forecast (see services/storage.ts).
  `CREATE TABLE disk_samples (
     key    TEXT NOT NULL,
     label  TEXT NOT NULL,
     t      INTEGER NOT NULL,
     used   INTEGER NOT NULL,
     total  INTEGER NOT NULL,
     PRIMARY KEY (key, t)
   );
   CREATE INDEX disk_samples_t ON disk_samples(t);`,
  // Sign-in sessions, so a restart or upgrade doesn't sign everyone out.
  `CREATE TABLE sessions (
     id          TEXT PRIMARY KEY,
     data        TEXT NOT NULL,
     expires_at  INTEGER NOT NULL
   );
   CREATE INDEX sessions_expires ON sessions(expires_at);`,
  // Who did what (see lib/audit.ts).
  `CREATE TABLE audit (
     id         INTEGER PRIMARY KEY AUTOINCREMENT,
     at         INTEGER NOT NULL,
     user_id    TEXT,
     user_name  TEXT,
     ip         TEXT,
     category   TEXT NOT NULL,
     message    TEXT NOT NULL,
     ok         INTEGER NOT NULL DEFAULT 1
   );
   CREATE INDEX audit_at ON audit(at);`,
  // Timeline samples for the buffering diagnosis (see services/diagnosis).
  `CREATE TABLE diag_ticks (
     t     INTEGER PRIMARY KEY,
     data  TEXT NOT NULL
   );`,
  // One row per play with the file's formats and how it was delivered,
  // for learning what each device can play (see services/playability).
  `CREATE TABLE device_plays (
     id          TEXT PRIMARY KEY,
     device_key  TEXT NOT NULL,
     item_id     TEXT NOT NULL,
     title       TEXT NOT NULL,
     at          INTEGER NOT NULL,
     data        TEXT NOT NULL
   );
   CREATE INDEX device_plays_at ON device_plays(at);`,
  // Plays are recorded from every media server, not only the main one.
  `ALTER TABLE plays ADD COLUMN server TEXT;
   ALTER TABLE plays ADD COLUMN server_name TEXT;`,
  // Webhooks received from Kometa (see services/kometa.ts).
  `CREATE TABLE kometa_events (
     id    INTEGER PRIMARY KEY AUTOINCREMENT,
     at    INTEGER NOT NULL,
     event TEXT NOT NULL,
     data  TEXT NOT NULL
   );`,
  // What each settings change replaced, so it can be undone (see services/configure).
  `CREATE TABLE config_snapshots (
     id          INTEGER PRIMARY KEY AUTOINCREMENT,
     at          INTEGER NOT NULL,
     target      TEXT NOT NULL,
     target_name TEXT NOT NULL,
     app         TEXT NOT NULL,
     user_name   TEXT,
     summary     TEXT NOT NULL,
     data        TEXT NOT NULL,
     failed      TEXT,
     undo_of     INTEGER,
     undone_by   INTEGER
   );
   CREATE INDEX config_snapshots_target ON config_snapshots(target, at);`,
  // StreamForge's own requests (see services/requests.ts).
  `CREATE TABLE requests (
     id             INTEGER PRIMARY KEY AUTOINCREMENT,
     type           TEXT NOT NULL,
     tmdb_id        INTEGER NOT NULL,
     tvdb_id        INTEGER,
     title          TEXT NOT NULL,
     year           INTEGER,
     poster         TEXT,
     backdrop       TEXT,
     seasons        TEXT NOT NULL DEFAULT '[]',
     is4k           INTEGER NOT NULL DEFAULT 0,
     status         TEXT NOT NULL,
     user_id        TEXT NOT NULL,
     user_name      TEXT NOT NULL,
     created_at     INTEGER NOT NULL,
     decided_at     INTEGER,
     decided_by     TEXT,
     reason         TEXT,
     instance       TEXT,
     arr_id         INTEGER,
     error          TEXT,
     available_at   INTEGER,
     imported_from  TEXT,
     profile_id     INTEGER,
     profile_name   TEXT,
     root_folder    TEXT,
     tags           TEXT,
     route          TEXT
   );
   CREATE INDEX requests_status ON requests(status);
   CREATE INDEX requests_user ON requests(user_id, created_at);
   CREATE INDEX requests_tmdb ON requests(type, tmdb_id);
   CREATE UNIQUE INDEX requests_imported ON requests(imported_from);`,
  // StreamForge accounts for people without a media server account (see services/accounts.ts).
  `CREATE TABLE accounts (
     id             TEXT PRIMARY KEY,
     username       TEXT NOT NULL UNIQUE,
     display_name   TEXT NOT NULL,
     password_hash  TEXT NOT NULL,
     created_at     INTEGER NOT NULL,
     created_by     TEXT,
     disabled       INTEGER NOT NULL DEFAULT 0,
     last_login_at  INTEGER
   );
   CREATE TABLE account_invites (
     token_hash   TEXT PRIMARY KEY,
     kind         TEXT NOT NULL,
     note         TEXT,
     account_id   TEXT,
     created_at   INTEGER NOT NULL,
     created_by   TEXT,
     expires_at   INTEGER NOT NULL,
     used_at      INTEGER
   );`,
  // Problems people report with a title (see services/issues.ts).
  `CREATE TABLE issues (
     id           INTEGER PRIMARY KEY AUTOINCREMENT,
     type         TEXT NOT NULL,
     tmdb_id      INTEGER NOT NULL,
     title        TEXT NOT NULL,
     poster       TEXT,
     season       INTEGER,
     episode      INTEGER,
     kind         TEXT NOT NULL,
     message      TEXT NOT NULL,
     user_id      TEXT NOT NULL,
     user_name    TEXT NOT NULL,
     status       TEXT NOT NULL,
     created_at   INTEGER NOT NULL,
     updated_at   INTEGER NOT NULL,
     resolved_at  INTEGER,
     resolved_by  TEXT
   );
   CREATE INDEX issues_status ON issues(status, updated_at);
   CREATE INDEX issues_title ON issues(type, tmdb_id);
   CREATE TABLE issue_comments (
     id         INTEGER PRIMARY KEY AUTOINCREMENT,
     issue_id   INTEGER NOT NULL,
     user_id    TEXT NOT NULL,
     user_name  TEXT NOT NULL,
     is_admin   INTEGER NOT NULL DEFAULT 0,
     message    TEXT NOT NULL,
     at         INTEGER NOT NULL
   );
   CREATE INDEX issue_comments_issue ON issue_comments(issue_id, at);`,
  // Everyone's own watchlist (see services/watchlist.ts).
  `CREATE TABLE watchlist (
     user_id   TEXT NOT NULL,
     type      TEXT NOT NULL,
     tmdb_id   INTEGER NOT NULL,
     title     TEXT NOT NULL,
     year      INTEGER,
     poster    TEXT,
     added_at  INTEGER NOT NULL,
     source    TEXT NOT NULL DEFAULT 'streamforge',
     PRIMARY KEY (user_id, type, tmdb_id)
   );`,
  // The requests API for apps (see server/appapi): numbers apps use for people, titles and instances.
  `CREATE TABLE appapi_people (
     id          INTEGER PRIMARY KEY AUTOINCREMENT,
     sf_id       TEXT NOT NULL UNIQUE,
     kind        INTEGER NOT NULL,
     name        TEXT NOT NULL,
     login       TEXT,
     admin       INTEGER NOT NULL DEFAULT 0,
     created_at  INTEGER NOT NULL,
     updated_at  INTEGER NOT NULL
   );
   CREATE TABLE appapi_titles (
     id          INTEGER PRIMARY KEY AUTOINCREMENT,
     type        TEXT NOT NULL,
     tmdb_id     INTEGER NOT NULL,
     tvdb_id     INTEGER,
     created_at  INTEGER NOT NULL,
     arrived_at  INTEGER,
     UNIQUE (type, tmdb_id)
   );
   CREATE TABLE appapi_numbers (
     kind  TEXT NOT NULL,
     key   TEXT NOT NULL,
     n     INTEGER NOT NULL,
     PRIMARY KEY (kind, key)
   );`,
  // Leaving soon: titles counting down to removal, and what became of them (see services/leaving.ts).
  `CREATE TABLE leaving (
     id          INTEGER PRIMARY KEY AUTOINCREMENT,
     key         TEXT NOT NULL,
     kind        TEXT NOT NULL,
     instance    TEXT NOT NULL,
     arr_id      INTEGER NOT NULL,
     tmdb_id     INTEGER,
     title       TEXT NOT NULL,
     year        INTEGER,
     size        INTEGER NOT NULL DEFAULT 0,
     poster      TEXT,
     added_at    INTEGER NOT NULL,
     leaves_at   INTEGER NOT NULL,
     status      TEXT NOT NULL DEFAULT 'leaving',
     decided_at  INTEGER,
     decided_by  TEXT,
     note        TEXT
   );
   CREATE INDEX leaving_status ON leaving (status, leaves_at);
   CREATE INDEX leaving_key ON leaving (key);`,
  // Movie nights: who's choosing, the titles to swipe through and the votes (see services/movieNight.ts).
  `CREATE TABLE movie_nights (
     code        TEXT PRIMARY KEY,
     host_id     TEXT NOT NULL,
     created_at  INTEGER NOT NULL,
     expires_at  INTEGER NOT NULL,
     data        TEXT NOT NULL
   );
   CREATE TABLE movie_night_votes (
     code     TEXT NOT NULL,
     user_id  TEXT NOT NULL,
     item_id  TEXT NOT NULL,
     yes      INTEGER NOT NULL,
     at       INTEGER NOT NULL,
     PRIMARY KEY (code, user_id, item_id)
   );`,
  // Smart pre-fetch: seasons searched for because someone was about to need them (see services/prefetch.ts).
  `CREATE TABLE prefetch (
     instance   TEXT NOT NULL,
     series_id  INTEGER NOT NULL,
     season     INTEGER NOT NULL,
     title      TEXT NOT NULL,
     at         INTEGER NOT NULL,
     missing    INTEGER NOT NULL DEFAULT 0,
     PRIMARY KEY (instance, series_id, season)
   );`,
];

/** Reads a JSON preference, or `fallback` when missing or unreadable. */
export function readPref<T>(key: string, fallback: T): T {
  const row = db.prepare('SELECT data FROM app_settings WHERE key = ?').get(key) as { data: string } | undefined;
  if (!row) return fallback;
  try {
    return JSON.parse(row.data) as T;
  } catch {
    return fallback;
  }
}

export function writePref(key: string, value: unknown) {
  db.prepare(
    `INSERT INTO app_settings (key, data, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
  ).run(key, JSON.stringify(value), new Date().toISOString());
}

const current = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
/** True when the database was there before this start (it had run migrations), i.e. not a new install. */
export const dbExisted = current > 0;
for (let i = current; i < migrations.length; i++) {
  db.exec('BEGIN');
  try {
    db.exec(migrations[i]!);
    db.exec(`PRAGMA user_version = ${i + 1}`);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
