import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { config, root } from './config.js';
import { tx, backup } from './db.js';
import { connect } from './live.js';
import { baseUrl } from './mail.js';
import { HttpError, dailyChecks } from './core.js';
import { routes, userFromToken } from './api.js';

const nm = (p) => path.join(root, 'node_modules', p);
const FONT = '@fontsource-variable/hanken-grotesk/files/hanken-grotesk-latin';
// Only these library files are served, under fixed names.
const VENDOR = {
  '/vendor/preact.js': nm('preact/dist/preact.mjs'),
  '/vendor/hooks.js': nm('preact/hooks/dist/hooks.mjs'),
  '/vendor/htm.js': nm('htm/dist/htm.module.js'),
  '/vendor/font.woff2': nm(`${FONT}-wght-normal.woff2`),
  '/vendor/font-ext.woff2': nm(`${FONT}-ext-wght-normal.woff2`),
};
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
const pub = path.join(root, 'public');
const COOKIE = 'wt_session';

function serveStatic(req, res, url) {
  let file = VENDOR[url.pathname];
  if (!file) {
    let p;
    try { p = decodeURIComponent(url.pathname); } catch { p = '/'; }
    file = path.join(pub, path.normalize(p));
    const inside = file.startsWith(pub + path.sep) && !path.basename(file).startsWith('.');
    if (!inside || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      if (path.extname(p)) { res.writeHead(404).end('Not found'); return; }
      file = path.join(pub, 'index.html'); // every app address opens the same page
    }
  }
  const stat = fs.statSync(file), etag = `"${stat.size}-${Math.round(stat.mtimeMs)}"`, ext = path.extname(url.pathname in VENDOR ? url.pathname : file);
  const headers = { 'Content-Type': MIME[ext] || 'application/octet-stream', ETag: etag, 'Cache-Control': ext === '.woff2' ? 'public, max-age=31536000' : 'no-cache' };
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers).end(); return; }
  let body = fs.readFileSync(file);
  // Browsers can't resolve a bare "preact" import, so point it at the served file.
  if (url.pathname === '/vendor/hooks.js') body = body.toString().replace(/from\s*(["'])preact\1/g, 'from"/vendor/preact.js"');
  res.writeHead(200, headers).end(req.method === 'HEAD' ? undefined : body);
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) { size += c.length; if (size > 12 * 1024 * 1024) throw new HttpError(413, 'That is too much data to send at once.'); chunks.push(c); }
  if (!size) return {};
  try { const o = JSON.parse(Buffer.concat(chunks).toString('utf8')); return o && typeof o === 'object' && !Array.isArray(o) ? o : {}; } catch { throw new HttpError(400, 'The request was not readable.'); }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'");
  try {
    if (!url.pathname.startsWith('/api/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Not allowed.');
      return serveStatic(req, res, url);
    }
    const token = (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1);
    const user = userFromToken(token);
    if (url.pathname === '/api/events') {
      if (!user) throw new HttpError(401, 'Sign in first.');
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      return connect(res, user.id);
    }
    // A page on another site can't add this header, so it can't act as a signed-in person.
    if (req.method !== 'GET' && req.headers['x-worktable'] !== '1') throw new HttpError(403, 'This request came from somewhere else.');
    const hit = routes.find((r) => r.method === req.method && r.re.test(url.pathname));
    if (!hit) throw new HttpError(404, 'Not found.');
    if (!user && !hit.open) throw new HttpError(401, 'Sign in to continue.');
    const ctx = {
      req, res, user, token, params: { ...hit.re.exec(url.pathname).groups }, query: url.searchParams,
      ip: (config.ipHeader && req.headers[config.ipHeader]) || (config.trustProxy && req.headers['x-forwarded-for']?.split(',').at(-1).trim()) || req.socket.remoteAddress,
      cookie: (v, ms) => res.setHeader('Set-Cookie', `${COOKIE}=${v}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.round(ms / 1000)}${baseUrl().startsWith('https:') ? '; Secure' : ''}`),
      body: hit.raw || req.method === 'GET' ? {} : await readJson(req),
    };
    const out = hit.async ? await hit.fn(ctx) : hit.raw || req.method === 'GET' ? hit.fn(ctx) : tx(() => hit.fn(ctx));
    if (hit.raw && !hit.async) return;
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify(out ?? { ok: true }));
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    if (status === 500) console.error(req.method, url.pathname, e);
    if (res.headersSent) return res.destroy();
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...(status === 413 ? { Connection: 'close' } : {}) }).end(JSON.stringify({ error: status === 500 ? 'Something went wrong on the server. Try again.' : e.message }));
  }
});

server.listen(config.port, config.host, () => console.log(`Worktable is running at ${baseUrl()} (data in ${config.dataDir})`));

const chores = () => { try { tx(dailyChecks); } catch (e) { console.error('daily checks', e); } try { backup(); } catch (e) { console.error('backup', e); } };
setTimeout(chores, 2000).unref();
setInterval(chores, 5 * 60000).unref();
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => process.exit(0));
