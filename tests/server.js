// Starts the built app against a throwaway Postgres. Each test file gets its own, so the files can run side by side.
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';

const freePort = () => new Promise((ok) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });
export const wait = async (f, what, tries = 100) => { for (let i = 0; i < tries; i++) { const v = await f(); if (v) return v; await new Promise((r) => setTimeout(r, 100)); } assert.fail('Timed out: ' + what); };

export async function start(env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worktable-test-')), dbPort = await freePort(), port = await freePort();
  const postgres = new EmbeddedPostgres({ databaseDir: path.join(dir, 'db'), port: dbPort, user: 'postgres', password: 'test', persistent: true, autoRehydrateSymlinks: true, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {} });
  await postgres.initialise(); await postgres.start();
  const url = `postgresql://postgres:test@127.0.0.1:${dbPort}/postgres`;
  await promisify(execFile)(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], { env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url } });
  const proc = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-p', port, '-H', '127.0.0.1'], { env: { ...process.env, NODE_ENV: 'production', PORT: port, DATABASE_URL: url, APP_URL: '', SMTP_HOST: '', SETUP_CODE: '', CRON_SECRET: 'cron-secret', APP_TIMEZONE: '', TRUST_PROXY: '', ...env }, stdio: ['ignore', 'ignore', 'inherit'] });
  const base = `http://127.0.0.1:${port}`, db = new pg.Pool({ connectionString: url, max: 2 });
  db.on('error', () => {});
  await wait(() => fetch(base + '/api/boot').then((r) => r.ok).catch(() => false), 'server start', 300);
  return {
    base, sql: async (q, a) => (await db.query(q, a)).rows,
    async stop() {
      if (proc.exitCode === null) { const gone = new Promise((r) => proc.once('exit', r)); proc.kill(); await gone; }
      await db.end(); await postgres.stop();
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    },
  };
}
export const client = (base) => new (class {
  cookie = '';
  async raw(method, p, body, headers = {}) { const r = await fetch(base + p, { method, headers: { 'X-Worktable': '1', cookie: this.cookie, ...headers }, body }); const c = r.headers.get('set-cookie'); if (c) this.cookie = c.split(';')[0]; return r; }
  async call(method, p, body, status = 200) { const r = await this.raw(method, '/api' + p, body ? JSON.stringify(body) : undefined, { 'Content-Type': 'application/json' }); const d = await r.json(); assert.equal(r.status, status, `${method} ${p}: ${JSON.stringify(d).slice(0, 300)}`); return d; }
  get = (p, s) => this.call('GET', p, null, s); post = (p, b = {}, s) => this.call('POST', p, b, s); patch = (p, b, s) => this.call('PATCH', p, b, s); put = (p, b, s) => this.call('PUT', p, b, s); del = (p, s) => this.call('DELETE', p, null, s);
})();
