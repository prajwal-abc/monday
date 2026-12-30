// Answers every /api request. Next.js calls this from app/api/[...path]/route.js.
import { config } from './config.js';
import { tx, run, one, background } from './db.js';
import { baseUrl } from './mail.js';
import { HttpError, dailyChecks } from './core.js';
import { routes, userFromToken, limit } from './api.js';

const COOKIE = 'wt_session';
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });

async function readJson(req) {
  const raw = await req.text();
  if (raw.length > 12 * 1024 * 1024) throw new HttpError(413, 'That is too much data to send at once.');
  if (!raw) return {};
  // Postgres can't store the zero character, so it is dropped here.
  const clean = raw.includes('\\u0000') ? (k, v) => (typeof v === 'string' ? v.replaceAll('\0', '') : v) : undefined;
  try { const o = JSON.parse(raw, clean); return o && typeof o === 'object' && !Array.isArray(o) ? o : {}; } catch { throw new HttpError(400, 'The request was not readable.'); }
}

/** The visitor's address. Headers are only believed when the host in front is known to set them. */
function visitor(req) {
  if (config.onVercel) return req.headers.get('x-real-ip') || 'unknown';
  return (config.trustProxy && req.headers.get('x-forwarded-for')?.split(',').at(-1).trim()) || 'local';
}

let checkedAt = 0;
/** Reminders and tidying. Vercel's free plan only runs these once a day, so people using the app also set them off. */
export async function chores(every = 15 * 60000) {
  const now = Date.now();
  // Only one server gets to claim each round.
  if (!await run("INSERT INTO settings(key,value) VALUES('choresAt',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE settings.value::bigint<=?", String(now), now - every)) return;
  await tx(dailyChecks);
  await run('DELETE FROM events WHERE created_at<?', now - 2 * 864e5);
  await run('DELETE FROM attempts WHERE at<?', now - 2 * 864e5);
  await run('DELETE FROM file_chunks c WHERE c.created_at<? AND NOT EXISTS(SELECT 1 FROM files f WHERE f.id=c.file_id)', now - 864e5);
}

async function cron(req) {
  if (!config.cronSecret || req.headers.get('authorization') !== `Bearer ${config.cronSecret}`) throw new HttpError(401, 'Not allowed.');
  await one('SELECT 1 x');
  await chores(0);
  return json({ ok: true });
}

export async function handle(req) {
  const url = new URL(req.url), path = url.pathname;
  try {
    if (path === '/api/cron') return await cron(req);
    // A page on another site can't add this header, so it can't act as a signed-in person.
    if (req.method !== 'GET' && req.headers.get('x-worktable') !== '1') throw new HttpError(403, 'This request came from somewhere else.');
    const hit = routes.find((r) => r.method === req.method && r.re.test(path));
    if (!hit) throw new HttpError(404, 'Not found.');
    const token = (req.headers.get('cookie') || '').split(/;\s*/).find((c) => c.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1);
    const user = await userFromToken(token);
    if (!user && !hit.open) throw new HttpError(401, 'Sign in to continue.');
    let cookie = null;
    const ctx = {
      req, user, token, params: { ...hit.re.exec(path).groups }, query: url.searchParams, ip: visitor(req),
      cookie: async (v, ms) => { cookie = `${COOKIE}=${v}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.round(ms / 1000)}${(await baseUrl()).startsWith('https:') ? '; Secure' : ''}`; },
      body: hit.raw || req.method === 'GET' ? {} : await readJson(req),
    };
    // Counted before the change starts, so a failed attempt still counts.
    for (const l of hit.limits?.(ctx) ?? []) await limit(...l);
    const out = hit.async || req.method === 'GET' ? await hit.fn(ctx) : await tx(() => hit.fn(ctx));
    if (user && checkedAt < Date.now() - 60000) { checkedAt = Date.now(); background(() => chores()); }
    if (out instanceof Response) return out;
    const res = json(out ?? { ok: true });
    if (cookie) res.headers.set('Set-Cookie', cookie);
    return res;
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    console.error(req.method, path, e);
    return json({ error: 'Something went wrong on the server. Try again.' }, 500);
  }
}
