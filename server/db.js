// The Postgres database, through Prisma. Tables are described in prisma/schema.prisma.
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes, createHash } from 'node:crypto';
import { after as afterResponse } from 'next/server';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { config } from './config.js';

function connect() {
  if (!config.databaseUrl) throw new Error('DATABASE_URL is not set. Add your Supabase connection string to the environment variables.');
  const u = new URL(config.databaseUrl);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  u.search = ''; // options such as pgbouncer=true are for other tools
  // Always encrypted away from this computer. Supabase signs its certificate itself, so it can't be checked against the usual list.
  const adapter = new PrismaPg({ connectionString: u.href, ssl: local ? false : { rejectUnauthorized: false }, max: 5, idleTimeoutMillis: 10000, connectionTimeoutMillis: 15000 });
  return new PrismaClient({ adapter });
}
// Kept on globalThis so reloading code during development doesn't open more and more connections.
const prisma = () => (globalThis.worktablePrisma ??= connect());

const current = new AsyncLocalStorage(); // the change being saved, if any
const conn = () => current.getStore()?.db ?? prisma();
const numbered = new Map();
/** Queries are written with ? and Postgres wants $1, $2… */
const pgSql = (sql) => { let s = numbered.get(sql); if (!s) { let n = 0; numbered.set(sql, (s = sql.replace(/\?/g, () => `$${++n}`))); } return s; };
const plain = (row) => { for (const k in row) if (typeof row[k] === 'bigint') row[k] = Number(row[k]); return row; };

export const all = async (sql, ...a) => (await conn().$queryRawUnsafe(pgSql(sql), ...a)).map(plain);
export const one = async (sql, ...a) => (await all(sql, ...a))[0];
/** Returns how many rows changed. */
export const run = (sql, ...a) => conn().$executeRawUnsafe(pgSql(sql), ...a);

const toColumn = (v) => (v === undefined ? null : v instanceof Uint8Array ? v : v !== null && typeof v === 'object' ? JSON.stringify(v) : typeof v === 'boolean' ? Number(v) : v);
/** Inserts rows that share the same columns, turning objects into JSON. */
export async function insertMany(table, rows) {
  if (!rows.length) return;
  const keys = Object.keys(rows[0]), size = Math.floor(20000 / keys.length); // Postgres allows 65,535 values in one query
  for (let i = 0; i < rows.length; i += size) {
    const part = rows.slice(i, i + size);
    await run(`INSERT INTO "${table}"(${keys.map((k) => `"${k}"`).join(',')}) VALUES ${part.map(() => `(${keys.map(() => '?').join(',')})`).join(',')}`, ...part.flatMap((r) => keys.map((k) => toColumn(r[k]))));
  }
}
export const insert = async (table, row) => { await insertMany(table, [row]); return row; };
/** Numbers rows 0, 1, 2… in the order given. */
export const setPositions = (table, ids) => run(`UPDATE "${table}" t SET position=v.n-1 FROM unnest(?::text[]) WITH ORDINALITY v(id,n) WHERE t.id=v.id`, ids);

export const newId = () => randomBytes(9).toString('base64url').replace(/^-/, 'x');
export const newToken = () => randomBytes(32).toString('base64url');
export const hash = (s) => createHash('sha256').update(s).digest('hex');

/** Work that carries on after the reply is sent, such as email. */
export const background = (fn) => afterResponse(async () => { try { await fn(); } catch (e) { console.error(e); } });
/** Work to do once a change is safely saved. Dropped if the change fails. */
export const after = (fn) => { const c = current.getStore(); if (c) c.queue.push(fn); else background(fn); };

/** Saves everything in fn, or nothing. One change runs at a time across all servers, so checks such as "is this the last admin?" hold. */
export async function tx(fn) {
  if (current.getStore()) return fn();
  const c = { db: null, queue: [], events: new Map() };
  const out = await prisma().$transaction(async (db) => {
    c.db = db;
    // The time limit frees the lock if a server is stopped halfway through a change.
    await db.$queryRawUnsafe("SELECT set_config('idle_in_transaction_session_timeout','20s',true), pg_advisory_xact_lock(727301)::text");
    return current.run(c, async () => {
      const result = await fn();
      await insertMany('events', [...c.events.values()]);
      return result;
    });
  }, { maxWait: 20000, timeout: 240000 });
  for (const f of c.queue) background(f);
  return out;
}
/** Notes something open browsers should hear about. Repeats within one change are sent once. */
export const addEvent = (row) => tx(async () => { current.getStore().events.set(JSON.stringify(row), { ...row, created_at: Date.now() }); });

export const getSetting = async (k) => { const r = await one('SELECT value FROM settings WHERE key=?', k); return r ? JSON.parse(r.value) : null; };
export const setSetting = (k, v) => run('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', k, JSON.stringify(v));
