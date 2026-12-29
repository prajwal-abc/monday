import { DatabaseSync } from 'node:sqlite';
import { randomBytes, createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

fs.mkdirSync(path.join(config.dataDir, 'uploads'), { recursive: true });
fs.mkdirSync(path.join(config.dataDir, 'backups'), { recursive: true });

export const db = new DatabaseSync(path.join(config.dataDir, 'worktable.db'));
// A rollback journal rather than WAL: WAL needs shared memory that external and network drives may not offer.
db.exec('PRAGMA journal_mode=TRUNCATE; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=4000;');

db.exec(`
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL, title TEXT DEFAULT '', color TEXT, password TEXT NOT NULL, role TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', prefs TEXT NOT NULL DEFAULT '{}', created_at INTEGER, last_seen INTEGER);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER);
CREATE TABLE IF NOT EXISTS invites(id TEXT PRIMARY KEY, email TEXT NOT NULL COLLATE NOCASE, role TEXT NOT NULL, token TEXT NOT NULL UNIQUE, board_id TEXT, invited_by TEXT, created_at INTEGER, expires_at INTEGER);
CREATE TABLE IF NOT EXISTS resets(token TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER);
CREATE TABLE IF NOT EXISTS workspaces(id TEXT PRIMARY KEY, name TEXT NOT NULL, color TEXT, position REAL);
CREATE TABLE IF NOT EXISTS boards(id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id), name TEXT NOT NULL, description TEXT DEFAULT '', privacy TEXT NOT NULL DEFAULT 'open', created_by TEXT, created_at INTEGER, deleted_at INTEGER);
CREATE TABLE IF NOT EXISTS board_members(board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, role TEXT NOT NULL, PRIMARY KEY(board_id,user_id));
CREATE TABLE IF NOT EXISTS favorites(user_id TEXT NOT NULL, board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE, PRIMARY KEY(user_id,board_id));
CREATE TABLE IF NOT EXISTS columns(id TEXT PRIMARY KEY, board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE, type TEXT NOT NULL, title TEXT NOT NULL, settings TEXT NOT NULL DEFAULT '{}', width INTEGER, position REAL, deleted_at INTEGER);
CREATE TABLE IF NOT EXISTS groups(id TEXT PRIMARY KEY, board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE, title TEXT NOT NULL, color TEXT, position REAL, deleted_at INTEGER);
CREATE TABLE IF NOT EXISTS items(id TEXT PRIMARY KEY, board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE, group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE, parent_id TEXT REFERENCES items(id) ON DELETE CASCADE, name TEXT NOT NULL, vals TEXT NOT NULL DEFAULT '{}', position REAL, created_by TEXT, created_at INTEGER, updated_by TEXT, updated_at INTEGER, archived_at INTEGER, deleted_at INTEGER);
CREATE INDEX IF NOT EXISTS items_board ON items(board_id);
CREATE INDEX IF NOT EXISTS items_parent ON items(parent_id);
CREATE TABLE IF NOT EXISTS updates(id TEXT PRIMARY KEY, item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE, parent_id TEXT REFERENCES updates(id) ON DELETE CASCADE, user_id TEXT NOT NULL, body TEXT NOT NULL, mentions TEXT NOT NULL DEFAULT '[]', likes TEXT NOT NULL DEFAULT '[]', created_at INTEGER, edited_at INTEGER);
CREATE INDEX IF NOT EXISTS updates_item ON updates(item_id);
CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY, item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE, column_id TEXT, name TEXT NOT NULL, mime TEXT, size INTEGER, user_id TEXT, created_at INTEGER);
CREATE INDEX IF NOT EXISTS files_item ON files(item_id);
CREATE TABLE IF NOT EXISTS activity(id INTEGER PRIMARY KEY, board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE, item_id TEXT, item_name TEXT, user_id TEXT, auto INTEGER DEFAULT 0, kind TEXT NOT NULL, field TEXT, old TEXT, new TEXT, created_at INTEGER);
CREATE INDEX IF NOT EXISTS activity_board ON activity(board_id, id);
CREATE INDEX IF NOT EXISTS activity_item ON activity(item_id);
CREATE TABLE IF NOT EXISTS notifications(id INTEGER PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, kind TEXT, text TEXT, board_id TEXT, item_id TEXT, actor_id TEXT, read_at INTEGER, created_at INTEGER);
CREATE INDEX IF NOT EXISTS notif_user ON notifications(user_id, id);
CREATE TABLE IF NOT EXISTS views(id TEXT PRIMARY KEY, board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE, name TEXT NOT NULL, type TEXT NOT NULL, config TEXT NOT NULL DEFAULT '{}', position REAL, form_token TEXT UNIQUE);
CREATE TABLE IF NOT EXISTS automations(id TEXT PRIMARY KEY, board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE, trigger TEXT NOT NULL, condition TEXT, actions TEXT NOT NULL, enabled INTEGER DEFAULT 1, runs INTEGER DEFAULT 0, last_run INTEGER, created_by TEXT, created_at INTEGER);
CREATE TABLE IF NOT EXISTS fired(key TEXT PRIMARY KEY, at INTEGER);
CREATE TABLE IF NOT EXISTS dashboards(id TEXT PRIMARY KEY, name TEXT NOT NULL, widgets TEXT NOT NULL DEFAULT '[]', created_by TEXT, created_at INTEGER);
CREATE TABLE IF NOT EXISTS emails(id INTEGER PRIMARY KEY, to_addr TEXT, subject TEXT, status TEXT, error TEXT, created_at INTEGER);
`);

const cache = new Map();
const prep = (sql) => { let s = cache.get(sql); if (!s) cache.set(sql, (s = db.prepare(sql))); return s; };
export const one = (sql, ...a) => prep(sql).get(...a);
export const all = (sql, ...a) => prep(sql).all(...a);
export const run = (sql, ...a) => prep(sql).run(...a);

/** Inserts a row, turning objects into JSON. */
export function insert(table, row) {
  const keys = Object.keys(row);
  run(`INSERT INTO ${table}(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`,
    ...keys.map((k) => { const v = row[k]; return v === undefined ? null : v !== null && typeof v === 'object' ? JSON.stringify(v) : typeof v === 'boolean' ? Number(v) : v; }));
  return row;
}

export const newId = () => randomBytes(9).toString('base64url').replace(/^-/, 'x');
export const newToken = () => randomBytes(32).toString('base64url');
export const hash = (s) => createHash('sha256').update(s).digest('hex');

// Work to do once a change is safely saved: live updates and emails. Dropped if the change fails.
let queue = [], depth = 0;
export const after = (fn) => { if (depth) queue.push(fn); else fn(); };
export function tx(fn) {
  if (depth) return fn();
  db.exec('BEGIN IMMEDIATE');
  depth = 1; queue = [];
  let out;
  try { out = fn(); db.exec('COMMIT'); } catch (e) { queue = []; try { db.exec('ROLLBACK'); } catch { /* already rolled back */ } throw e; } finally { depth = 0; }
  const todo = queue; queue = [];
  for (const f of todo) { try { f(); } catch (e) { console.error(e); } }
  return out;
}

export const getSetting = (k) => { const r = one('SELECT value FROM settings WHERE key=?', k); return r ? JSON.parse(r.value) : null; };
export const setSetting = (k, v) => run('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', k, JSON.stringify(v));

/** One dated copy of the database a day; the newest seven are kept. */
export function backup() {
  const dir = path.join(config.dataDir, 'backups');
  const file = path.join(dir, `worktable-${new Date().toISOString().slice(0, 10)}.db`);
  if (fs.existsSync(file)) return;
  db.prepare('VACUUM INTO ?').run(file);
  const old = fs.readdirSync(dir).filter((f) => /^worktable-\d{4}-\d\d-\d\d\.db$/.test(f)).sort().slice(0, -7);
  for (const f of old) fs.unlinkSync(path.join(dir, f));
}
