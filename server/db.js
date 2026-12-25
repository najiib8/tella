import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  -- new: must confirm the rules; selfie: must send a selfie; pending: waiting for review; active; banned
  status TEXT NOT NULL DEFAULT 'new',
  name TEXT NOT NULL DEFAULT '', dob TEXT, area TEXT NOT NULL DEFAULT '', bio TEXT NOT NULL DEFAULT '',
  interests TEXT NOT NULL DEFAULT '[]', confirmed_at INTEGER, created_at INTEGER NOT NULL,
  vouched TEXT NOT NULL DEFAULT 'selfie'); -- how she was checked: selfie or invite
-- used_at is kept even if the person deletes her account, so a code never works twice
CREATE TABLE IF NOT EXISTS invites(code TEXT PRIMARY KEY, note TEXT NOT NULL, created_at INTEGER NOT NULL, expires INTEGER NOT NULL, used_at INTEGER);
CREATE TABLE IF NOT EXISTS codes(email TEXT PRIMARY KEY, hash TEXT NOT NULL, expires INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS hits(key TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS hits_key ON hits(key, at);
CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY, user INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS selfies(user INTEGER PRIMARY KEY REFERENCES users ON DELETE CASCADE, image BLOB NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS banned(email_hash TEXT PRIMARY KEY, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS friends(
  a INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, -- who said hi
  b INTEGER NOT NULL REFERENCES users ON DELETE CASCADE,
  status TEXT NOT NULL, PRIMARY KEY(a, b)); -- pending, accepted, declined
CREATE TABLE IF NOT EXISTS skips(user INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, other INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, PRIMARY KEY(user, other));
CREATE TABLE IF NOT EXISTS blocks(user INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, other INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, PRIMARY KEY(user, other));
CREATE TABLE IF NOT EXISTS groups(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, interest TEXT NOT NULL, about TEXT NOT NULL, created_by INTEGER REFERENCES users ON DELETE SET NULL);
CREATE TABLE IF NOT EXISTS members(grp INTEGER NOT NULL REFERENCES groups ON DELETE CASCADE, user INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, PRIMARY KEY(grp, user));
CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY AUTOINCREMENT, room TEXT NOT NULL, sender INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, body TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS messages_room ON messages(room, id);
CREATE TABLE IF NOT EXISTS reads(user INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, room TEXT NOT NULL, last INTEGER NOT NULL, PRIMARY KEY(user, room));
CREATE TABLE IF NOT EXISTS reports(id INTEGER PRIMARY KEY AUTOINCREMENT,
  reporter INTEGER REFERENCES users ON DELETE SET NULL, target INTEGER REFERENCES users ON DELETE SET NULL,
  target_name TEXT NOT NULL, reason TEXT NOT NULL, detail TEXT NOT NULL, evidence TEXT NOT NULL, open INTEGER NOT NULL DEFAULT 1, at INTEGER NOT NULL);
`;

export function openDb(path) {
  const db = new DatabaseSync(path);
  // secure_delete overwrites deleted rows, so reviewed selfies do not linger in the file
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON; PRAGMA busy_timeout=5000;');
  db.exec(SCHEMA);
  if (!db.prepare('PRAGMA table_info(users)').all().some(c => c.name === 'vouched')) db.exec("ALTER TABLE users ADD COLUMN vouched TEXT NOT NULL DEFAULT 'selfie'");
  const cache = new Map();
  const stmt = sql => cache.get(sql) ?? cache.set(sql, db.prepare(sql)).get(sql);
  return {
    get: (sql, ...a) => stmt(sql).get(...a),
    all: (sql, ...a) => stmt(sql).all(...a),
    run: (sql, ...a) => stmt(sql).run(...a),
    tx(fn) {
      db.exec('BEGIN IMMEDIATE');
      try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
    checkpoint: () => db.exec('PRAGMA wal_checkpoint(TRUNCATE)'),
    close: () => db.close(),
  };
}
