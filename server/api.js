import { scryptSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { config } from './config.js';
import { one, all, run, insert, insertMany, setPositions, newId, newToken, hash, getSetting, setSetting, tx } from './db.js';
import { push, online, latestEvent, eventsSince } from './live.js';
import { deliver, sendLater, smtp, baseUrl, appName } from './mail.js';
import { TEMPLATES, COLUMN_TYPES, COMPUTED, COLORS, defaultSettings, label, compileFormula, isDone, dueDay, normalizeValue, isDay, toDay } from '../public/js/shared.js';
import * as core from './core.js';

const { HttpError, bad, denied, missing, text, boardFor, itemFor, columnsOf, groupsOf, liveItems, columnIn, groupIn, touchBoard, touchHome, log } = core;
const DAY = 864e5;
export const routes = [];
/** opts.open: no sign-in needed. opts.raw: the handler reads the request itself. opts.async: it isn't saved as one change.
 * opts.limits: how often it may be tried, as [key, times, milliseconds]. */
const route = (method, pattern, fn, opts = {}) => routes.push({ method, re: new RegExp('^/api' + pattern.replace(/:(\w+)/g, '(?<$1>[\\w-]+)') + '$'), fn, ...opts });

// ---------- Passwords, sessions, limits ----------
const hashPw = (pw) => { const salt = randomBytes(16); return `${salt.toString('hex')}:${scryptSync(pw, salt, 64).toString('hex')}`; };
const checkPw = (pw, stored) => { const [s, h] = stored.split(':'); return timingSafeEqual(scryptSync(pw, Buffer.from(s, 'hex'), 64), Buffer.from(h, 'hex')); };
const DUMMY = hashPw(randomBytes(8).toString('hex'));
const password = (v) => { if (typeof v !== 'string' || v.length < 8) throw bad('Use a password of at least 8 characters.'); if (v.length > 200) throw bad('That password is too long.'); return v; };
const emailAddr = (v) => { const s = text(v, 254).toLowerCase(); if (!/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(s)) throw bad(s ? `"${s}" isn't a valid email address.` : 'Enter an email address.'); return s; };
/** Counted in the database, since each request may reach a different server. */
export async function limit(key, max, ms) {
  const now = Date.now();
  const { id } = await one('INSERT INTO attempts(key,at) VALUES(?,?) RETURNING id', key, now);
  if ((await one('SELECT count(*) n FROM attempts WHERE key=? AND at>?', key, now - ms)).n <= max) return;
  await run('DELETE FROM attempts WHERE id=?', id);
  throw new HttpError(429, 'Too many attempts. Wait a few minutes and try again.');
}

async function signIn(ctx, userId) {
  const token = newToken();
  await insert('sessions', { token: hash(token), user_id: userId, expires_at: Date.now() + 30 * DAY });
  await run('DELETE FROM sessions WHERE expires_at<?', Date.now());
  await ctx.cookie(token, 30 * DAY);
}
export async function userFromToken(token) {
  if (!token) return null;
  const u = await one("SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires_at>? AND u.status='active'", hash(token), Date.now());
  if (u && (u.last_seen ?? 0) < Date.now() - 60000) await run('UPDATE users SET last_seen=? WHERE id=?', Date.now(), u.id);
  return u ?? null;
}
const admin = (ctx) => { if (ctx.user.role !== 'admin') throw denied('Only an admin can do that.'); };
const maker = (ctx) => { if (!['admin', 'member'].includes(ctx.user.role)) throw denied(); };
const safeUser = (u, full = true) => ({ id: u.id, name: u.name, title: u.title, color: u.color, role: u.role, status: u.status, ...(full ? { email: u.email, last_seen: u.last_seen } : {}) });
const addUser = async ({ email, name, pw, role }) => {
  const u = { id: newId(), email, name, title: '', color: COLORS[(await one('SELECT count(*) n FROM users')).n % 10], password: hashPw(pw), role, status: 'active', prefs: '{}', created_at: Date.now(), last_seen: Date.now() };
  await insert('users', u);
  return u;
};

route('GET', '/boot', async ({ user }) => {
  const app = { name: await appName() };
  if (!user) return { me: null, setup: !await one('SELECT 1 x FROM users LIMIT 1'), needCode: !!config.setupCode, app };
  const cursor = await latestEvent(); // read first, so nothing that changes meanwhile is missed
  const every = await all('SELECT id,workspace_id,name,description,privacy,created_by,created_at FROM boards WHERE deleted_at IS NULL ORDER BY created_at'), can = await core.accessTo(user, every);
  const boards = every.filter((b) => can.has(b.id));
  const guest = user.role === 'guest';
  const spaces = await all('SELECT * FROM workspaces ORDER BY position');
  return {
    me: { ...safeUser(user), prefs: JSON.parse(user.prefs) }, app: { ...app, url: await baseUrl(), mail: !!(await smtp())?.host },
    users: (await all('SELECT * FROM users ORDER BY lower(name)')).map((u) => safeUser(u, !guest)),
    workspaces: guest ? spaces.filter((w) => boards.some((b) => b.workspace_id === w.id)) : spaces, boards,
    favorites: (await all('SELECT board_id FROM favorites WHERE user_id=?', user.id)).map((r) => r.board_id),
    dashboards: guest ? [] : await all('SELECT id,name,created_by FROM dashboards ORDER BY created_at'),
    unread: (await one('SELECT count(*) n FROM notifications WHERE user_id=? AND read_at IS NULL', user.id)).n, online: await online(), cursor,
  };
}, { open: true });
route('GET', '/changes', async ({ user, query }) => {
  const list = await eventsSince(Number(query.get('since')) || 0, user.id);
  const ids = [...new Set(list.map((e) => e.board_id).filter(Boolean))];
  const can = ids.length ? await core.accessTo(user, await all('SELECT * FROM boards WHERE deleted_at IS NULL AND id=ANY(?)', ids)) : new Map();
  return { cursor: list.at(-1)?.id ?? null, boards: ids.filter((id) => can.has(id)), home: list.some((e) => e.type !== 'board') };
});

// ---------- Sign up, in and out ----------
route('POST', '/auth/setup', async (ctx) => {
  const b = ctx.body;
  if (await one('SELECT 1 x FROM users LIMIT 1')) throw denied('This app is already set up. Ask an admin for an invitation.');
  if (config.setupCode && b.code !== config.setupCode) throw denied("That setup code isn't right.");
  const u = await addUser({ email: emailAddr(b.email), name: text(b.name, 80, 'your name'), pw: password(b.password), role: 'admin' });
  if (text(b.team, 60)) await setSetting('teamName', text(b.team, 60));
  const w = { id: newId(), name: text(b.team, 60) || 'Main workspace', color: COLORS[0], position: 0 };
  await insert('workspaces', w);
  const board = await core.buildBoard({ workspaceId: w.id, name: b.samples ? 'Example: creative projects' : 'First board', privacy: 'open', template: b.samples ? TEMPLATES.creative : TEMPLATES.blank }, u, !!b.samples);
  await signIn(ctx, u.id);
  return { board };
}, { open: true, limits: (ctx) => [['setup:' + ctx.ip, 20, 6e5]] });
route('POST', '/auth/login', async (ctx) => {
  const email = text(ctx.body.email, 254).toLowerCase();
  const u = await one("SELECT * FROM users WHERE email=? AND status='active'", email);
  if (!checkPw(String(ctx.body.password ?? '').slice(0, 200), u?.password ?? DUMMY) || !u) throw new HttpError(401, "That email and password don't match.");
  await signIn(ctx, u.id);
}, { open: true, limits: (ctx) => [[`login:${ctx.ip}:${text(ctx.body.email, 254).toLowerCase()}`, 10, 9e5], ['login:' + ctx.ip, 60, 9e5]] });
route('POST', '/auth/logout', async (ctx) => { if (ctx.token) await run('DELETE FROM sessions WHERE token=?', hash(ctx.token)); await ctx.cookie('', 0); }, { open: true });
const resetLink = async (userId) => {
  const token = newToken();
  await run('DELETE FROM resets WHERE user_id=?', userId);
  await insert('resets', { token: hash(token), user_id: userId, expires_at: Date.now() + DAY });
  return `${await baseUrl()}/reset/${token}`;
};
route('POST', '/auth/forgot', async (ctx) => {
  const email = emailAddr(ctx.body.email);
  const u = await one("SELECT * FROM users WHERE email=? AND status='active'", email);
  if (u && (await smtp())?.host) await sendLater({ to: u.email, subject: `Reset your ${await appName()} password`, lines: ['Use the button below to choose a new password. The link works for 24 hours.', "If you didn't ask for this, you can ignore this email."], button: { text: 'Choose a new password', url: await resetLink(u.id) } });
  return { mail: !!(await smtp())?.host };
}, { open: true, limits: (ctx) => [['forgot:' + ctx.ip, 10, 36e5], ['forgot:' + emailAddr(ctx.body.email), 3, 36e5]] });
route('POST', '/auth/reset', async (ctx) => {
  const r = await one('SELECT * FROM resets WHERE token=? AND expires_at>?', hash(String(ctx.body.token ?? '')), Date.now());
  if (!r) throw bad('This reset link has expired or was already used. Ask for a new one.');
  await run('UPDATE users SET password=? WHERE id=?', hashPw(password(ctx.body.password)), r.user_id);
  await run('DELETE FROM resets WHERE user_id=?', r.user_id); await run('DELETE FROM sessions WHERE user_id=?', r.user_id);
  await signIn(ctx, r.user_id);
}, { open: true, limits: (ctx) => [['reset:' + ctx.ip, 20, 9e5]] });

// ---------- Invitations ----------
const ROLES = ['admin', 'member', 'viewer', 'guest'];
const inviteBy = async (token) => await one('SELECT * FROM invites WHERE token=? AND expires_at>?', hash(String(token ?? '')), Date.now());
route('GET', '/invite/:token', async ({ params }) => {
  const i = await inviteBy(params.token);
  if (!i) throw missing('That invitation');
  return { email: i.email, role: i.role, by: (await core.getUser(i.invited_by))?.name, team: await getSetting('teamName') || await appName() };
}, { open: true });
route('POST', '/invite/:token', async (ctx) => {
  const i = await inviteBy(ctx.params.token);
  if (!i) throw missing('That invitation');
  if (await one('SELECT 1 x FROM users WHERE email=?', i.email)) throw bad('You already have an account. Sign in instead.');
  const u = await addUser({ email: i.email, name: text(ctx.body.name, 80, 'your name'), pw: password(ctx.body.password), role: i.role });
  for (const x of await all('SELECT * FROM invites WHERE email=?', i.email)) if (x.board_id && await one('SELECT 1 x FROM boards WHERE id=?', x.board_id)) await run('INSERT INTO board_members(board_id,user_id,role) VALUES(?,?,?) ON CONFLICT DO NOTHING', x.board_id, u.id, 'editor');
  await run('DELETE FROM invites WHERE email=?', i.email);
  if (i.invited_by) await core.notify(i.invited_by, { kind: 'joined', text: `${u.name} accepted your invitation and joined the team`, actorId: u.id });
  await signIn(ctx, u.id); await touchHome();
  return { board: i.board_id };
}, { open: true, limits: (ctx) => [['accept:' + ctx.ip, 20, 9e5]] });
async function sendInvite(inv, token, from) {
  const link = `${await baseUrl()}/invite/${token}`;
  const team = await getSetting('teamName') || await appName();
  const r = await deliver({ to: inv.email, subject: `${from.name} invited you to ${team} on ${await appName()}`, lines: [`${from.name} invited you to work with ${team} on ${await appName()}, where the team plans projects and tracks tasks.`, 'The link works for 14 days.'], button: { text: 'Accept invitation', url: link } });
  return { id: inv.id, email: inv.email, link, ...r };
}
route('GET', '/invites', async (ctx) => { admin(ctx); return await all('SELECT id,email,role,board_id,invited_by,created_at,expires_at FROM invites ORDER BY created_at DESC'); });
route('POST', '/invites', async (ctx) => {
  maker(ctx);
  const { body: b, user } = ctx;
  const board = b.board ? await boardFor(user, b.board, 'edit') : null;
  const role = ROLES.includes(b.role) ? b.role : 'member';
  if (user.role !== 'admin' && !(role === 'member' || role === 'viewer' || role === 'guest')) throw denied('Only an admin can invite another admin.');
  if (role === 'guest' && !board) throw bad('Choose the board this guest should see.');
  const emails = [...new Set((Array.isArray(b.emails) ? b.emails : String(b.emails ?? '').split(/[\s,;]+/)).filter(Boolean).map(emailAddr))];
  if (!emails.length) throw bad('Enter at least one email address.');
  if (emails.length > 50) throw bad('Invite up to 50 people at a time.');
  await limit('invite:' + user.id, 200, DAY);
  const inviteOne = async (email) => {
    const u = await one('SELECT * FROM users WHERE email=?', email);
    if (u) {
      if (u.status !== 'active') return { email, status: 'inactive' };
      if (!board) return { email, status: 'member' };
      if (!await one('SELECT 1 x FROM board_members WHERE board_id=? AND user_id=?', board.id, u.id)) {
        await insert('board_members', { board_id: board.id, user_id: u.id, role: 'editor' });
        await core.notify(u.id, { kind: 'board', text: `${user.name} added you to ${board.name}`, boardId: board.id, actorId: user.id, email: true });
      }
      return { email, status: 'added' };
    }
    const token = newToken();
    await run('DELETE FROM invites WHERE email=? AND board_id IS NOT DISTINCT FROM ?', email, board?.id ?? null);
    const inv = { id: newId(), email, role, token: hash(token), board_id: board?.id, invited_by: user.id, created_at: Date.now(), expires_at: Date.now() + 14 * DAY };
    await insert('invites', inv);
    return { inv, token };
  };
  const made = await tx(async () => {
    const list = [];
    for (const email of emails) list.push(await inviteOne(email));
    if (board) await touchBoard(board.id);
    await touchHome();
    return list;
  });
  return Promise.all(made.map(async (m) => (m.inv ? await sendInvite(m.inv, m.token, user) : m)));
}, { async: true });
route('POST', '/invites/:id/resend', async (ctx) => {
  admin(ctx);
  const inv = await one('SELECT * FROM invites WHERE id=?', ctx.params.id);
  if (!inv) throw missing('That invitation');
  const token = newToken();
  await run('UPDATE invites SET token=?, expires_at=? WHERE id=?', hash(token), Date.now() + 14 * DAY, inv.id);
  return await sendInvite(inv, token, ctx.user);
}, { async: true });
route('DELETE', '/invites/:id', async (ctx) => { admin(ctx); await run('DELETE FROM invites WHERE id=?', ctx.params.id); });

// ---------- People ----------
route('PATCH', '/me', async ({ user, body: b }) => {
  const prefs = JSON.parse(user.prefs);
  for (const k of ['emailAssigned', 'emailMentions', 'emailDue']) if (typeof b.prefs?.[k] === 'boolean') prefs[k] = b.prefs[k];
  if (['light', 'dark', 'auto'].includes(b.prefs?.theme)) prefs.theme = b.prefs.theme;
  await run('UPDATE users SET name=?, title=?, color=?, prefs=? WHERE id=?', b.name === undefined ? user.name : text(b.name, 80, 'your name'), b.title === undefined ? user.title : text(b.title, 80), COLORS.includes(b.color) ? b.color : user.color, JSON.stringify(prefs), user.id);
  await touchHome();
});
route('POST', '/me/password', async (ctx) => {
  if (!checkPw(String(ctx.body.current ?? '').slice(0, 200), ctx.user.password)) throw bad("Your current password isn't right.");
  await run('UPDATE users SET password=? WHERE id=?', hashPw(password(ctx.body.password)), ctx.user.id);
  await run('DELETE FROM sessions WHERE user_id=? AND token<>?', ctx.user.id, hash(ctx.token));
}, { limits: (ctx) => [['pw:' + ctx.user.id, 10, 9e5]] });
route('PATCH', '/users/:id', async (ctx) => {
  admin(ctx);
  const u = await core.getUser(ctx.params.id);
  if (!u) throw missing('That person');
  const role = ROLES.includes(ctx.body.role) ? ctx.body.role : u.role;
  const status = ['active', 'disabled'].includes(ctx.body.status) ? ctx.body.status : u.status;
  if (u.role === 'admin' && u.status === 'active' && (role !== 'admin' || status !== 'active') && (await one("SELECT count(*) n FROM users WHERE role='admin' AND status='active'")).n < 2) throw bad('The team needs at least one admin. Make someone else an admin first.');
  await run('UPDATE users SET role=?, status=? WHERE id=?', role, status, u.id);
  if (status !== 'active') { await run('DELETE FROM sessions WHERE user_id=?', u.id); }
  await touchHome();
});
route('POST', '/users/:id/reset-link', async (ctx) => {
  admin(ctx);
  const u = await core.getUser(ctx.params.id);
  if (!u || u.status !== 'active') throw missing('That person');
  return { link: await resetLink(u.id) };
});

// ---------- App settings ----------
route('GET', '/settings', async (ctx) => {
  admin(ctx);
  const s = await smtp();
  return { appName: await appName(), teamName: await getSetting('teamName') || '', appUrl: await baseUrl(), urlLocked: !!config.appUrl, mailLocked: !!config.smtp, smtp: s ? { host: s.host, port: s.port, user: s.user, from: s.from, hasPass: !!s.pass } : null, emails: await all('SELECT * FROM emails ORDER BY id DESC LIMIT 30') };
});
route('PATCH', '/settings', async (ctx) => {
  admin(ctx);
  const b = ctx.body;
  if (b.appName !== undefined) await setSetting('appName', text(b.appName, 40, 'an app name'));
  if (b.teamName !== undefined) await setSetting('teamName', text(b.teamName, 60));
  if (b.appUrl !== undefined && !config.appUrl) {
    const u = text(b.appUrl, 300).replace(/\/+$/, '');
    if (u && !/^https?:\/\/[^\s/]+$/.test(u)) throw bad('Enter the web address like https://work.example.com');
    await setSetting('appUrl', u);
  }
  if (b.smtp !== undefined && !config.smtp) {
    if (!b.smtp?.host) await setSetting('smtp', null);
    else {
      const port = Number(b.smtp.port) || 587, from = text(b.smtp.from, 254) || text(b.smtp.user, 254);
      emailAddr(from);
      const old = await getSetting('smtp');
      // A saved password only carries over to the same server, so it can't be sent to a different one.
      const keep = old && old.host === text(b.smtp.host, 254) && old.user === text(b.smtp.user, 254) ? old.pass : '';
      await setSetting('smtp', { host: text(b.smtp.host, 254), port, user: text(b.smtp.user, 254), from, pass: b.smtp.pass ? String(b.smtp.pass).slice(0, 500) : keep });
    }
  }
  await touchHome();
});
route('POST', '/settings/test-email', async (ctx) => {
  admin(ctx); await limit('testmail:' + ctx.user.id, 10, 6e5);
  return await deliver({ to: ctx.user.email, subject: `${await appName()} test email`, lines: ['Email is working. Invitations and notifications will now be sent.'] });
}, { async: true });

// ---------- Workspaces ----------
route('POST', '/workspaces', async (ctx) => { maker(ctx); const w = { id: newId(), name: text(ctx.body.name, 60, 'a workspace name'), color: COLORS.includes(ctx.body.color) ? ctx.body.color : COLORS[(await one('SELECT count(*) n FROM workspaces')).n % 10], position: Date.now() }; await insert('workspaces', w); await touchHome(); return w; });
route('PATCH', '/workspaces/:id', async (ctx) => { maker(ctx); await run('UPDATE workspaces SET name=?, color=coalesce(?,color) WHERE id=?', text(ctx.body.name, 60, 'a workspace name'), COLORS.includes(ctx.body.color) ? ctx.body.color : null, ctx.params.id); await touchHome(); });
route('DELETE', '/workspaces/:id', async (ctx) => {
  admin(ctx);
  if (await one('SELECT 1 x FROM boards WHERE workspace_id=?', ctx.params.id)) throw bad('Move or permanently delete the boards in this workspace first, including any in the trash.');
  if ((await one('SELECT count(*) n FROM workspaces')).n < 2) throw bad('You need at least one workspace.');
  await run('DELETE FROM workspaces WHERE id=?', ctx.params.id); await touchHome();
});

// ---------- Boards ----------
route('GET', '/boards/:id', async ({ user, params }) => {
  const board = await boardFor(user, params.id);
  const items = await liveItems(board.id);
  const count = Object.fromEntries((await all('SELECT u.item_id i,count(*) n FROM updates u JOIN items t ON t.id=u.item_id WHERE t.board_id=? GROUP BY u.item_id', board.id)).map((r) => [r.i, r.n]));
  return {
    board: { ...board, access: await core.access(user, board), own: await core.ownsBoard(user, board) && user.role !== 'viewer' },
    columns: await columnsOf(board.id), groups: await groupsOf(board.id), items: items.map((i) => ({ ...i, updates: count[i.id] || 0 })),
    files: await all('SELECT f.id,f.item_id,f.column_id,f.name,f.mime,f.size,f.user_id,f.created_at FROM files f JOIN items i ON i.id=f.item_id WHERE i.board_id=? ORDER BY f.created_at', board.id),
    views: (await all('SELECT * FROM views WHERE board_id=? ORDER BY position', board.id)).map((v) => ({ ...v, config: JSON.parse(v.config) })),
    members: await all('SELECT user_id,role FROM board_members WHERE board_id=?', board.id),
    automations: (await all('SELECT * FROM automations WHERE board_id=? ORDER BY created_at', board.id)).map((a) => ({ ...a, trigger: JSON.parse(a.trigger), condition: a.condition ? JSON.parse(a.condition) : null, actions: JSON.parse(a.actions) })),
  };
});
route('POST', '/boards', async (ctx) => {
  maker(ctx);
  const b = ctx.body;
  if (!await one('SELECT 1 x FROM workspaces WHERE id=?', b.workspace ?? '')) throw missing('That workspace');
  const template = Object.hasOwn(TEMPLATES, b.template) ? TEMPLATES[b.template] : TEMPLATES.blank;
  const id = await core.buildBoard({ workspaceId: b.workspace, name: text(b.name, 120, 'a board name'), privacy: b.privacy === 'private' ? 'private' : 'open', template }, ctx.user, !!b.samples);
  await touchHome();
  return { id };
});
route('PATCH', '/boards/:id', async ({ user, params, body: b }) => {
  const board = await boardFor(user, params.id, b.privacy || b.workspace ? 'own' : 'edit');
  if (b.workspace && !await one('SELECT 1 x FROM workspaces WHERE id=?', b.workspace)) throw missing('That workspace');
  await run('UPDATE boards SET name=?, description=?, privacy=?, workspace_id=? WHERE id=?', b.name === undefined ? board.name : text(b.name, 120, 'a board name'), b.description === undefined ? board.description : text(b.description, 2000), ['open', 'private'].includes(b.privacy) ? b.privacy : board.privacy, b.workspace || board.workspace_id, board.id);
  if (b.privacy === 'private') await run('INSERT INTO board_members(board_id,user_id,role) VALUES(?,?,?) ON CONFLICT DO NOTHING', board.id, user.id, 'owner');
  await touchBoard(board.id); await touchHome();
});
route('DELETE', '/boards/:id', async ({ user, params }) => { const b = await boardFor(user, params.id, 'own'); await run('UPDATE boards SET deleted_at=? WHERE id=?', Date.now(), b.id); await touchHome(); });
route('POST', '/boards/:id/duplicate', async (ctx) => {
  maker(ctx);
  const src = await boardFor(ctx.user, ctx.params.id), withItems = !!ctx.body.items;
  // Ids are long and random, so swapping them in the JSON text is safe and catches every reference.
  const map = new Map();
  const fresh = (id) => { if (!map.has(id)) map.set(id, newId()); return map.get(id); };
  const cols = await columnsOf(src.id), groups = await groupsOf(src.id), items = withItems ? await liveItems(src.id) : [];
  for (const x of [src, ...cols, ...groups, ...items]) fresh(x.id);
  const swap = (o) => JSON.parse(JSON.stringify(o).replace(/"([\w-]{12})"/g, (m, id) => (map.has(id) ? `"${map.get(id)}"` : m)));
  const now = Date.now();
  await insert('boards', { ...swap(src), name: `${src.name} (copy)`, created_by: ctx.user.id, created_at: now });
  const id = map.get(src.id);
  await insert('board_members', { board_id: id, user_id: ctx.user.id, role: 'owner' });
  for (const c of cols) await insert('columns', swap(c));
  for (const g of groups) await insert('groups', swap(g));
  await insertMany('items', items.map((i) => ({ ...swap(i), created_by: ctx.user.id, created_at: now, updated_by: ctx.user.id, updated_at: now })));
  for (const v of await all('SELECT * FROM views WHERE board_id=?', src.id)) await insert('views', { ...v, id: newId(), board_id: id, config: swap(JSON.parse(v.config)), form_token: v.type === 'form' ? newToken().slice(0, 22) : null });
  for (const a of await all('SELECT * FROM automations WHERE board_id=?', src.id)) await insert('automations', { ...a, id: newId(), board_id: id, trigger: swap(JSON.parse(a.trigger)), condition: a.condition ? swap(JSON.parse(a.condition)) : null, actions: swap(JSON.parse(a.actions)), runs: 0, last_run: null, created_by: ctx.user.id, created_at: now });
  await touchHome();
  return { id };
});
route('POST', '/boards/:id/favorite', async ({ user, params, body }) => {
  const b = await boardFor(user, params.id);
  if (body.on) await run('INSERT INTO favorites(user_id,board_id) VALUES(?,?) ON CONFLICT DO NOTHING', user.id, b.id); else await run('DELETE FROM favorites WHERE user_id=? AND board_id=?', user.id, b.id);
  await push({ type: 'home' }, user.id);
});
route('PUT', '/boards/:id/members/:user', async ({ user, params, body }) => {
  const b = await boardFor(user, params.id, 'edit');
  if (!await core.getUser(params.user)) throw missing('That person');
  const role = ['owner', 'editor', 'viewer'].includes(body.role) ? body.role : 'editor';
  const cur = await one('SELECT role FROM board_members WHERE board_id=? AND user_id=?', b.id, params.user);
  if ((role === 'owner' || cur) && !await core.ownsBoard(user, b)) throw denied('Only the board owner or an admin can change board roles.');
  await run('INSERT INTO board_members(board_id,user_id,role) VALUES(?,?,?) ON CONFLICT(board_id,user_id) DO UPDATE SET role=excluded.role', b.id, params.user, role);
  if (!cur) await core.notify(params.user, { kind: 'board', text: `${user.name} added you to ${b.name}`, boardId: b.id, actorId: user.id, email: true });
  await touchBoard(b.id); await touchHome();
});
route('DELETE', '/boards/:id/members/:user', async ({ user, params }) => {
  const b = await boardFor(user, params.id);
  if (params.user !== user.id && !await core.ownsBoard(user, b)) throw denied('Only the board owner or an admin can remove people.');
  if (!await one("SELECT 1 x FROM board_members WHERE board_id=? AND role='owner' AND user_id<>?", b.id, params.user) && b.privacy === 'private') throw bad('A private board needs an owner. Make someone else the owner first.');
  await run('DELETE FROM board_members WHERE board_id=? AND user_id=?', b.id, params.user);
  await touchHome(); await touchBoard(b.id);
});
route('GET', '/boards/:id/activity', async ({ user, params, query }) => {
  const b = await boardFor(user, params.id);
  return await all('SELECT * FROM activity WHERE board_id=? AND id<? ORDER BY id DESC LIMIT 60', b.id, Number(query.get('before')) || Number.MAX_SAFE_INTEGER);
});

// ---------- Columns and groups ----------
function cleanSettings(type, s = {}) {
  if (type === 'status' || type === 'tags') {
    const seen = new Set();
    const labels = (Array.isArray(s.labels) ? s.labels : []).slice(0, 60).map((l) => {
      let id = /^[\w-]{4,20}$/.test(l.id ?? '') ? l.id : label('', '').id;
      if (seen.has(id)) id = label('', '').id;
      seen.add(id);
      return { id, name: text(l.name, 60, 'a name for every label'), color: /^#[0-9a-f]{6}$/i.test(l.color) ? l.color : COLORS[0], done: !!l.done };
    });
    if (type === 'status' && !labels.length) throw bad('A status column needs at least one label.');
    return { labels };
  }
  if (type === 'number') return { unit: String(s.unit ?? '').slice(0, 6), unitAt: s.unitAt === 'after' ? 'after' : 'before', summary: ['sum', 'avg', 'min', 'max', 'none'].includes(s.summary) ? s.summary : 'sum' };
  if (type === 'formula') {
    const formula = String(s.formula ?? '').slice(0, 1000).trim();
    if (formula) try { compileFormula(formula); } catch (e) { throw bad(`Formula problem: ${e.message}.`); }
    return { formula };
  }
  return {};
}
const uniqueTitle = async (boardId, title, selfId) => { if ((await columnsOf(boardId)).some((c) => c.id !== selfId && c.title.toLowerCase() === title.toLowerCase())) throw bad(`There's already a column called ${title}.`); return title; };
route('POST', '/boards/:id/columns', async ({ user, params, body: b }) => {
  const board = await boardFor(user, params.id, 'edit');
  if (!Object.hasOwn(COLUMN_TYPES, b.type)) throw bad('Choose a column type.');
  if ((await columnsOf(board.id)).length >= 60) throw bad('A board can have up to 60 columns.');
  let title = text(b.title, 60).replace(/[{}]/g, '') || COLUMN_TYPES[b.type].name;
  if (!b.title) { const base = title; for (let i = 2; (await columnsOf(board.id)).some((c) => c.title.toLowerCase() === title.toLowerCase()); i++) title = `${base} ${i}`; }
  const c = await core.addColumn(board.id, b.type, await uniqueTitle(board.id, title), cleanSettings(b.type, b.settings || defaultSettings(b.type)));
  await log(board.id, 'column_added', { user, now: title }); await touchBoard(board.id);
  return c;
});
route('PATCH', '/boards/:id/columns/:col', async ({ user, params, body: b }) => {
  const board = await boardFor(user, params.id, 'edit'), c = await columnIn(board.id, params.col);
  let title = c.title;
  if (b.title !== undefined) {
    title = await uniqueTitle(board.id, text(b.title, 60, 'a column name').replace(/[{}]/g, ''), c.id);
    if (title !== c.title) for (const f of await columnsOf(board.id)) if (f.type === 'formula' && f.settings.formula.includes(`{${c.title}}`)) await run('UPDATE columns SET settings=? WHERE id=?', JSON.stringify({ formula: f.settings.formula.replaceAll(`{${c.title}}`, `{${title}}`) }), f.id);
  }
  const settings = b.settings ? cleanSettings(c.type, b.settings) : (await columnIn(board.id, c.id)).settings;
  if (b.settings && c.type === 'status') {
    const gone = c.settings.labels.filter((l) => !settings.labels.some((x) => x.id === l.id)).map((l) => l.id);
    if (gone.length && (await liveItems(board.id)).some((i) => gone.includes(i.vals[c.id]))) throw bad('A label you removed is still used by some tasks. Change those tasks first.');
  }
  const width = Number.isFinite(b.width) ? Math.max(70, Math.min(600, Math.round(b.width))) : c.width;
  await run('UPDATE columns SET title=?, settings=?, width=? WHERE id=?', title, JSON.stringify(settings), width, c.id);
  if (b.before !== undefined) {
    const ids = (await columnsOf(board.id)).map((x) => x.id).filter((x) => x !== c.id), at = ids.indexOf(b.before);
    ids.splice(at < 0 ? ids.length : at, 0, c.id);
    await setPositions('columns', ids);
  }
  await touchBoard(board.id);
});
route('DELETE', '/boards/:id/columns/:col', async ({ user, params }) => { const b = await boardFor(user, params.id, 'edit'), c = await columnIn(b.id, params.col); await run('UPDATE columns SET deleted_at=? WHERE id=?', Date.now(), c.id); await log(b.id, 'column_deleted', { user, old: c.title }); await touchBoard(b.id); });
route('POST', '/boards/:id/columns/:col/restore', async ({ user, params }) => { const b = await boardFor(user, params.id, 'edit'); await run('UPDATE columns SET deleted_at=NULL WHERE id=? AND board_id=?', params.col, b.id); await touchBoard(b.id); });
route('POST', '/boards/:id/groups', async ({ user, params, body }) => { const b = await boardFor(user, params.id, 'edit'); const g = await core.addGroup(b.id, text(body.title, 120) || 'New group', COLORS.includes(body.color) ? body.color : null, !!body.top); await log(b.id, 'group_added', { user, now: g.title }); await touchBoard(b.id); return g; });
route('PATCH', '/boards/:id/groups/:group', async ({ user, params, body: b }) => {
  const board = await boardFor(user, params.id, 'edit'), g = await groupIn(board.id, params.group);
  await run('UPDATE groups SET title=?, color=? WHERE id=?', b.title === undefined ? g.title : text(b.title, 120, 'a group name'), COLORS.includes(b.color) ? b.color : g.color, g.id);
  if (b.move) {
    const ids = (await groupsOf(board.id)).map((x) => x.id), i = ids.indexOf(g.id), j = i + (b.move < 0 ? -1 : 1);
    if (j >= 0 && j < ids.length) { [ids[i], ids[j]] = [ids[j], ids[i]]; await setPositions('groups', ids); }
  }
  await touchBoard(board.id);
});
route('DELETE', '/boards/:id/groups/:group', async ({ user, params }) => {
  const b = await boardFor(user, params.id, 'edit'), g = await groupIn(b.id, params.group);
  if ((await groupsOf(b.id)).length < 2) throw bad('A board needs at least one group.');
  await run('UPDATE groups SET deleted_at=? WHERE id=?', Date.now(), g.id); await log(b.id, 'group_deleted', { user, old: g.title }); await touchBoard(b.id);
});
route('POST', '/boards/:id/groups/:group/restore', async ({ user, params }) => { const b = await boardFor(user, params.id, 'edit'); await run('UPDATE groups SET deleted_at=NULL WHERE id=? AND board_id=?', params.group, b.id); await touchBoard(b.id); });

// ---------- Tasks ----------
route('POST', '/boards/:id/items', async ({ user, params, body: b }) => { const board = await boardFor(user, params.id, 'edit'); return await core.createItem(board.id, { name: b.name, groupId: b.group, parentId: b.parent, vals: b.vals && typeof b.vals === 'object' ? b.vals : {}, top: !!b.top }, user); });
route('PATCH', '/items/:id', async ({ user, params, body: b }) => {
  const item = await itemFor(user, params.id, 'edit');
  if (b.name !== undefined) await core.renameItem(item, b.name, user);
  for (const [id, v] of Object.entries(b.vals || {})) {
    const col = await columnIn(item.board_id, id);
    // The timer has its own route; here people can only correct the total.
    await core.setValue(item, col, col.type === 'time' && v ? { total: v.total, running: item.vals[id]?.running } : v, user);
  }
  if (b.group !== undefined || b.before !== undefined) await core.moveItem(item, b.group ?? item.group_id, b.before, user);
});
route('POST', '/items/:id/timer', async ({ user, params, body }) => {
  const item = await itemFor(user, params.id, 'edit'), col = await columnIn(item.board_id, body.col);
  if (col.type !== 'time') throw bad("That isn't a time tracking column.");
  const v = item.vals[col.id] || { total: 0, running: null };
  if (body.on && !v.running) await core.setValue(item, col, { total: v.total, running: { by: user.id, since: Date.now() } }, user);
  if (!body.on && v.running) await core.setValue(item, col, { total: v.total + (Date.now() - v.running.since) / 1000, running: null }, user);
});
route('POST', '/items/bulk', async ({ user, body: b }) => {
  const ids = Array.isArray(b.ids) ? b.ids.slice(0, 2000) : [];
  const items = [];
  for (const id of ids) items.push(await itemFor(user, id, 'edit'));
  for (const it of items) {
    if (b.action === 'delete') await core.stampItem(it, 'deleted_at', true, user);
    else if (b.action === 'archive') await core.stampItem(it, 'archived_at', true, user);
    else if (b.action === 'duplicate') await core.copyItem(it, user);
    else if (b.action === 'move') await core.moveItem(it, b.group, null, user);
    else if (b.action === 'value') await core.setValue(it, await columnIn(it.board_id, b.col), b.value, user);
    else throw bad('Choose an action.');
  }
});
route('POST', '/items/restore', async ({ user, body }) => {
  for (const id of (Array.isArray(body.ids) ? body.ids : []).slice(0, 2000)) {
    const it = await one('SELECT * FROM items WHERE id=?', String(id));
    if (!it) continue;
    await boardFor(user, it.board_id, 'edit');
    if (it.deleted_at) await core.stampItem(it, 'deleted_at', false, user);
    if (it.archived_at) await core.stampItem(it, 'archived_at', false, user);
  }
});
route('GET', '/items/:id', async ({ user, params }) => {
  const item = await itemFor(user, params.id);
  return {
    updates: (await all('SELECT * FROM updates WHERE item_id=? ORDER BY created_at', item.id)).map((u) => ({ ...u, likes: JSON.parse(u.likes), mentions: JSON.parse(u.mentions) })),
    activity: await all('SELECT * FROM activity WHERE item_id=? ORDER BY id DESC LIMIT 200', item.id),
  };
});
route('POST', '/items/:id/updates', async ({ user, params, body: b }) => {
  const item = await itemFor(user, params.id); // people with view access may comment
  const body = text(b.body, 10000, 'an update');
  const parent = b.parent ? await one('SELECT * FROM updates WHERE id=? AND item_id=?', b.parent, item.id) : null;
  if (b.parent && !parent) throw missing('That update');
  const names = await core.usersById();
  const mentions = [...new Set(Array.isArray(b.mentions) ? b.mentions : [])].filter((id) => names[id] && body.includes('@' + names[id].name)).slice(0, 50);
  await insert('updates', { id: newId(), item_id: item.id, parent_id: parent ? parent.parent_id || parent.id : null, user_id: user.id, body, mentions, likes: [], created_at: Date.now() });
  const short = body.length > 200 ? body.slice(0, 200) + '…' : body;
  for (const id of mentions) await core.notify(id, { kind: 'mention', text: `${user.name} mentioned you on "${item.name}": ${short}`, boardId: item.board_id, itemId: item.id, actorId: user.id });
  const people = (await columnsOf(item.board_id)).filter((c) => c.type === 'people').flatMap((c) => item.vals[c.id] || []);
  const others = new Set([...people, ...(await all('SELECT DISTINCT user_id FROM updates WHERE item_id=?', item.id)).map((r) => r.user_id)]);
  for (const id of others) if (!mentions.includes(id)) await core.notify(id, { kind: 'reply', text: `${user.name} posted on "${item.name}": ${short}`, boardId: item.board_id, itemId: item.id, actorId: user.id });
  await log(item.board_id, 'update', { item, user, now: short }); await touchBoard(item.board_id);
});
const updateFor = async (user, id) => { const u = await one('SELECT * FROM updates WHERE id=?', id); if (!u) throw missing('That update'); return { u, item: await itemFor(user, u.item_id) }; };
route('PATCH', '/updates/:id', async ({ user, params, body }) => { const { u, item } = await updateFor(user, params.id); if (u.user_id !== user.id) throw denied('You can only edit your own updates.'); await run('UPDATE updates SET body=?, edited_at=? WHERE id=?', text(body.body, 10000, 'an update'), Date.now(), u.id); await touchBoard(item.board_id); });
route('DELETE', '/updates/:id', async ({ user, params }) => { const { u, item } = await updateFor(user, params.id); if (u.user_id !== user.id && user.role !== 'admin') throw denied('You can only delete your own updates.'); await run('DELETE FROM updates WHERE id=?', u.id); await touchBoard(item.board_id); });
route('POST', '/updates/:id/like', async ({ user, params }) => { const { u, item } = await updateFor(user, params.id); const l = JSON.parse(u.likes); await run('UPDATE updates SET likes=? WHERE id=?', JSON.stringify(l.includes(user.id) ? l.filter((x) => x !== user.id) : [...l, user.id]), u.id); await touchBoard(item.board_id); });

// ---------- Files ----------
// Kept in the database in pieces, because Vercel accepts at most 4.5 MB per request. The browser sends larger files one piece at a time.
const removeFiles = async (rows) => { const ids = rows.map((f) => f.id); if (ids.length) { await run('DELETE FROM file_chunks WHERE file_id=ANY(?)', ids); await run('DELETE FROM files WHERE id=ANY(?)', ids); } };
route('POST', '/items/:id/files', async (ctx) => {
  const { user, query } = ctx;
  const item = await itemFor(user, ctx.params.id, 'edit');
  const col = query.get('col');
  if (col && (await columnIn(item.board_id, col)).type !== 'file') throw bad("That isn't a files column.");
  const name = text((query.get('name') || 'file').replace(/\\/g, '/').split('/').pop().replace(/[\x00-\x1f]/g, ''), 200) || 'file';
  const data = Buffer.from(await ctx.req.arrayBuffer());
  return await tx(async () => {
    // "upload" is the id given back for the first piece. "more" means another piece follows.
    const upload = query.get('upload'), id = upload || newId();
    const sent = await one('SELECT count(*) n, coalesce(sum(length(data)),0) size FROM file_chunks WHERE file_id=? AND user_id=? AND item_id=?', id, user.id, item.id);
    if (upload && (!sent.n || await one('SELECT 1 x FROM files WHERE id=?', id))) throw missing('That upload');
    const size = sent.size + data.length;
    if (size > config.maxUpload) throw new HttpError(413, `Files can be up to ${Math.round(config.maxUpload / 1048576)} MB.`);
    await insert('file_chunks', { file_id: id, n: sent.n, user_id: user.id, item_id: item.id, data, created_at: Date.now() });
    if (query.has('more')) return { upload: id };
    await insert('files', { id, item_id: item.id, column_id: col, name, mime: String(ctx.req.headers.get('content-type') || '').slice(0, 100), size, user_id: user.id, created_at: Date.now() });
    await log(item.board_id, 'file_added', { item, user, now: name }); await touchBoard(item.board_id);
    return { id };
  });
}, { raw: true, async: true });
const INLINE = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', pdf: 'application/pdf' };
route('GET', '/files/:id', async ({ user, params, query }) => {
  const f = await one('SELECT * FROM files WHERE id=?', params.id);
  if (!f) throw missing('That file');
  await itemFor(user, f.item_id);
  const mime = INLINE[f.name.split('.').pop().toLowerCase()];
  const inline = mime && !query.has('download');
  let n = 0;
  // One piece is read at a time, so large files don't fill the server's memory.
  const body = new ReadableStream({
    async pull(out) {
      const part = await one('SELECT data FROM file_chunks WHERE file_id=? AND n=?', f.id, n++);
      if (!part) out.close(); else if (part.data.length) out.enqueue(new Uint8Array(part.data)); else out.close();
    },
  });
  return new Response(body, { headers: { 'Content-Type': inline ? mime : 'application/octet-stream', 'Content-Length': String(f.size), 'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16))}`, 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'", 'Cache-Control': 'private, max-age=3600' } });
}, { raw: true });
route('DELETE', '/files/:id', async ({ user, params }) => { const f = await one('SELECT * FROM files WHERE id=?', params.id); if (!f) return; const item = await itemFor(user, f.item_id, 'edit'); await removeFiles([f]); await log(item.board_id, 'file_deleted', { item, user, old: f.name }); await touchBoard(item.board_id); });

// ---------- Views, forms, automations ----------
const VIEW_TYPES = ['table', 'kanban', 'calendar', 'timeline', 'chart', 'workload', 'files', 'form'];
const viewConfig = (c) => { const s = JSON.stringify(c && typeof c === 'object' ? c : {}); if (s.length > 20000) throw bad('This view has too many settings.'); return s; };
route('POST', '/boards/:id/views', async ({ user, params, body: b }) => {
  const board = await boardFor(user, params.id, 'edit');
  if (!VIEW_TYPES.includes(b.type)) throw bad('Choose a view.');
  const v = { id: newId(), board_id: board.id, name: text(b.name, 60) || b.type, type: b.type, config: viewConfig(b.config), position: ((await one('SELECT max(position) p FROM views WHERE board_id=?', board.id)).p ?? 0) + 1, form_token: b.type === 'form' ? newToken().slice(0, 22) : null };
  await insert('views', v); await touchBoard(board.id);
  return { id: v.id };
});
const viewFor = async (user, id) => { const v = await one('SELECT * FROM views WHERE id=?', id); if (!v) throw missing('That view'); await boardFor(user, v.board_id, 'edit'); return v; };
route('PATCH', '/views/:id', async ({ user, params, body: b }) => { const v = await viewFor(user, params.id); await run('UPDATE views SET name=?, config=? WHERE id=?', b.name === undefined ? v.name : text(b.name, 60, 'a view name'), b.config === undefined ? v.config : viewConfig(b.config), v.id); await touchBoard(v.board_id); });
route('DELETE', '/views/:id', async ({ user, params }) => { const v = await viewFor(user, params.id); if ((await one('SELECT count(*) n FROM views WHERE board_id=?', v.board_id)).n < 2) throw bad('A board needs at least one view.'); await run('DELETE FROM views WHERE id=?', v.id); await touchBoard(v.board_id); });

const FORM_TYPES = ['text', 'longtext', 'email', 'phone', 'number', 'date', 'link', 'status', 'tags', 'checkbox', 'rating'];
async function formFor(token) {
  const v = await one("SELECT v.* FROM views v JOIN boards b ON b.id=v.board_id WHERE v.form_token=? AND v.type='form' AND b.deleted_at IS NULL", token);
  const cfg = v && JSON.parse(v.config);
  if (!v || !cfg.open) throw new HttpError(404, "This form isn't accepting responses.");
  const cols = await columnsOf(v.board_id);
  const fields = (cfg.fields || []).map((f) => ({ ...f, col: cols.find((c) => c.id === f.id && FORM_TYPES.includes(c.type)) })).filter((f) => f.col);
  return { v, cfg, fields };
}
route('GET', '/form/:token', async ({ params }) => { const { cfg, fields } = await formFor(params.token); return { title: cfg.title || 'Send a request', about: cfg.about || '', nameLabel: cfg.nameLabel || 'What do you need?', fields: fields.map((f) => ({ id: f.col.id, title: f.col.title, type: f.col.type, required: !!f.required, labels: f.col.settings.labels?.map((l) => ({ id: l.id, name: l.name })) })) }; }, { open: true });
route('POST', '/form/:token', async (ctx) => {
  const { v, cfg, fields } = await formFor(ctx.params.token);
  if (ctx.body.website) return; // hidden field that only bots fill in
  const vals = {};
  for (const f of fields) {
    let val;
    try { val = normalizeValue(f.col, ctx.body.vals?.[f.col.id]); } catch (e) { throw bad(`${f.col.title}: ${e.message}`); }
    if (val === null && f.required) throw bad(`${f.col.title} is required.`);
    if (val !== null) vals[f.col.id] = val;
  }
  const status = (await columnsOf(v.board_id)).find((c) => c.type === 'status');
  if (status && !vals[status.id] && !fields.some((f) => f.col.id === status.id)) vals[status.id] = status.settings.labels[0].id;
  await core.createItem(v.board_id, { name: ctx.body.name, groupId: (await groupsOf(v.board_id)).find((g) => g.id === cfg.group)?.id, vals }, null);
}, { open: true, limits: (ctx) => [['form:' + ctx.ip, 20, 6e5]] });

route('POST', '/boards/:id/automations', async ({ user, params, body }) => { const b = await boardFor(user, params.id, 'edit'); if ((await one('SELECT count(*) n FROM automations WHERE board_id=?', b.id)).n >= 50) throw bad('A board can have up to 50 automations.'); const a = { id: newId(), board_id: b.id, ...await core.checkAutomation(b.id, body), created_by: user.id, created_at: Date.now() }; await insert('automations', a); await touchBoard(b.id); return { id: a.id }; });
const autoFor = async (user, id) => { const a = await one('SELECT * FROM automations WHERE id=?', id); if (!a) throw missing('That automation'); await boardFor(user, a.board_id, 'edit'); return a; };
route('PATCH', '/automations/:id', async ({ user, params, body: b }) => {
  const a = await autoFor(user, params.id);
  if (b.enabled !== undefined) await run('UPDATE automations SET enabled=? WHERE id=?', b.enabled ? 1 : 0, a.id);
  if (b.trigger) { const c = await core.checkAutomation(a.board_id, b); await run('UPDATE automations SET trigger=?, condition=?, actions=? WHERE id=?', JSON.stringify(c.trigger), c.condition ? JSON.stringify(c.condition) : null, JSON.stringify(c.actions), a.id); }
  await touchBoard(a.board_id);
});
route('DELETE', '/automations/:id', async ({ user, params }) => { const a = await autoFor(user, params.id); await run('DELETE FROM automations WHERE id=?', a.id); await touchBoard(a.board_id); });

// ---------- Import ----------
function readCell(col, raw, users) {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  if (col.type === 'status' || col.type === 'tags') {
    const ids = (col.type === 'tags' ? s.split(/\s*[,;]\s*/) : [s]).filter(Boolean).map((n) => {
      let l = col.settings.labels.find((x) => x.name.toLowerCase() === n.toLowerCase());
      if (!l && col.settings.labels.length < 60) { l = label(n.slice(0, 60), COLORS[col.settings.labels.length % COLORS.length], /^(done|complete|completed|finished|closed)$/i.test(n)); col.settings.labels.push(l); col.dirty = true; }
      return l?.id;
    }).filter(Boolean);
    return col.type === 'tags' ? ids : ids[0] ?? null;
  }
  if (col.type === 'people') return s.split(/\s*[,;]\s*/).map((n) => users.find((u) => u.name.toLowerCase() === n.toLowerCase() || u.email.toLowerCase() === n.toLowerCase())?.id).filter(Boolean);
  const day = (t) => (isDay(t) ? t : Number.isNaN(Date.parse(t)) ? null : toDay(new Date(t)));
  if (col.type === 'date') return day(s);
  if (col.type === 'timeline') { const [a, b] = s.split(/\s+(?:to|-|–)\s+/); return day(a) ? { from: day(a), to: day(b ?? a) || day(a) } : null; }
  if (col.type === 'checkbox') return /^(yes|true|1|x|✓|v)$/i.test(s);
  if (col.type === 'time' || col.type === 'dependency') return null;
  return s;
}
route('POST', '/boards/:id/import', async ({ user, params, body: b }) => {
  const board = await boardFor(user, params.id, 'edit');
  const headers = Array.isArray(b.headers) ? b.headers.slice(0, 60).map((h) => text(String(h ?? ''), 60).replace(/[{}]/g, '')) : [];
  const rows = Array.isArray(b.rows) ? b.rows : [];
  if (!headers.length || !rows.length) throw bad('That file has no rows to import.');
  if (rows.length > 5000) throw bad('Import up to 5,000 rows at a time.');
  const find = (...names) => headers.findIndex((h) => names.includes(h.toLowerCase()));
  let nameAt = find('name', 'task', 'item', 'title', 'task name'); if (nameAt < 0) nameAt = 0;
  const groupAt = find('group', 'section');
  const cols = await columnsOf(board.id);
  const map = [];
  for (const [i, h] of headers.entries()) {
    let c = null;
    if (i !== nameAt && i !== groupAt && h) {
      c = cols.find((x) => x.title.toLowerCase() === h.toLowerCase()) ?? null;
      if (c) { if (COMPUTED.has(c.type)) c = null; } else if (cols.length < 60) { c = await core.addColumn(board.id, 'text', h, {}); cols.push(c); }
    }
    map.push(c);
  }
  const users = await core.activeUsers(), groups = await groupsOf(board.id);
  const made = [], people = new Set(users.map((u) => u.id));
  let n = 0, skipped = 0;
  for (const r of rows) {
    if (!Array.isArray(r)) continue;
    const name = String(r[nameAt] ?? '').trim();
    if (!name) { if (r.some((x) => String(x ?? '').trim())) skipped++; continue; }
    let g = groups[0];
    const gn = groupAt >= 0 ? String(r[groupAt] ?? '').trim().slice(0, 120) : '';
    if (gn) { g = groups.find((x) => x.title.toLowerCase() === gn.toLowerCase()); if (!g) { g = await core.addGroup(board.id, gn); groups.push(g); } }
    const vals = {};
    map.forEach((c, i) => { if (!c) return; const v = readCell(c, r[i], users); try { const x = normalizeValue(c, v, { users: people }); if (x !== null) vals[c.id] = x; } catch { /* a value that doesn't fit is left blank */ } });
    made.push({ id: newId(), board_id: board.id, group_id: g.id, name: name.slice(0, 500), vals, position: 1e6 + Date.now() / 1e4 + n / 1e4, created_by: user.id, created_at: Date.now(), updated_by: user.id, updated_at: Date.now() });
    n++;
  }
  for (const c of cols) if (c.dirty) await run('UPDATE columns SET settings=? WHERE id=?', JSON.stringify(c.settings), c.id);
  await insertMany('items', made);
  await log(board.id, 'imported', { user, now: `${n} tasks` }); await touchBoard(board.id);
  return { added: n, skipped };
});

// ---------- Dashboards ----------
const widgets = (w) => { const s = JSON.stringify(Array.isArray(w) ? w.slice(0, 40) : []); if (s.length > 40000) throw bad('This dashboard is too large.'); return s; };
const team = (ctx) => { if (ctx.user.role === 'guest') throw denied('Guests only see the boards they were invited to.'); };
route('GET', '/dashboards/:id', async (ctx) => { team(ctx); const d = await one('SELECT * FROM dashboards WHERE id=?', ctx.params.id); if (!d) throw missing('That dashboard'); return { ...d, widgets: JSON.parse(d.widgets) }; });
route('POST', '/dashboards', async (ctx) => { maker(ctx); const d = { id: newId(), name: text(ctx.body.name, 80, 'a dashboard name'), widgets: widgets(ctx.body.widgets), created_by: ctx.user.id, created_at: Date.now() }; await insert('dashboards', d); await touchHome(); return { id: d.id }; });
route('PATCH', '/dashboards/:id', async (ctx) => { maker(ctx); const d = await one('SELECT * FROM dashboards WHERE id=?', ctx.params.id); if (!d) throw missing('That dashboard'); await run('UPDATE dashboards SET name=?, widgets=? WHERE id=?', ctx.body.name === undefined ? d.name : text(ctx.body.name, 80, 'a dashboard name'), ctx.body.widgets === undefined ? d.widgets : widgets(ctx.body.widgets), d.id); await touchHome(); });
route('DELETE', '/dashboards/:id', async (ctx) => { maker(ctx); const d = await one('SELECT * FROM dashboards WHERE id=?', ctx.params.id); if (d && d.created_by !== ctx.user.id && ctx.user.role !== 'admin') throw denied('Only the person who made this dashboard or an admin can delete it.'); await run('DELETE FROM dashboards WHERE id=?', ctx.params.id); await touchHome(); });

// ---------- My work, inbox, search, trash ----------
/** Boards the person can open, each with their access. */
const myBoards = async (user) => { const list = await all('SELECT * FROM boards WHERE deleted_at IS NULL'), can = await core.accessTo(user, list); return list.filter((b) => can.has(b.id)).map((b) => ({ ...b, access: can.get(b.id) })); };
route('GET', '/my-work', async ({ user, query }) => {
  const who = query.get('user') || user.id;
  const out = [];
  for (const b of await myBoards(user)) {
    const cols = await columnsOf(b.id), people = cols.filter((c) => c.type === 'people');
    if (!people.length) continue;
    const status = cols.find((c) => c.type === 'status'), groups = Object.fromEntries((await groupsOf(b.id)).map((g) => [g.id, g]));
    const items = await liveItems(b.id), names = Object.fromEntries(items.map((i) => [i.id, i.name]));
    for (const i of items) if (people.some((c) => i.vals[c.id]?.includes(who))) out.push({ id: i.id, name: i.name, parent: names[i.parent_id], board: b.id, boardName: b.name, group: groups[i.group_id].title, groupColor: groups[i.group_id].color, due: dueDay(i, cols), done: isDone(i, cols), status: status ? { col: status.id, value: i.vals[status.id] ?? null, labels: status.settings.labels } : null, canEdit: b.access === 'edit' });
  }
  return out;
});
route('GET', '/notifications', async ({ user }) => { const can = new Set((await myBoards(user)).map((b) => b.id)); return (await all('SELECT * FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 100', user.id)).filter((n) => !n.board_id || can.has(n.board_id)); });
route('POST', '/notifications/read', async ({ user, body }) => { if (body.id) await run('UPDATE notifications SET read_at=? WHERE id=? AND user_id=? AND read_at IS NULL', Date.now(), Number(body.id), user.id); else await run('UPDATE notifications SET read_at=? WHERE user_id=? AND read_at IS NULL', Date.now(), user.id); await push({ type: 'home' }, user.id); });
route('GET', '/search', async ({ user, query }) => {
  const q = text(query.get('q'), 100);
  if (q.length < 2) return { boards: [], items: [], updates: [] };
  const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`, boards = await myBoards(user), ids = new Map(boards.map((b) => [b.id, b.name]));
  const live = 'i.deleted_at IS NULL AND i.archived_at IS NULL AND g.deleted_at IS NULL AND (i.parent_id IS NULL OR EXISTS(SELECT 1 FROM items p WHERE p.id=i.parent_id AND p.deleted_at IS NULL AND p.archived_at IS NULL))';
  const pick = (rows) => rows.filter((r) => ids.has(r.board_id)).slice(0, 25).map((r) => ({ ...r, boardName: ids.get(r.board_id) }));
  return {
    boards: boards.filter((b) => b.name.toLowerCase().includes(q.toLowerCase())).slice(0, 10).map((b) => ({ id: b.id, name: b.name })),
    items: pick(await all(`SELECT i.id,i.name,i.board_id FROM items i JOIN groups g ON g.id=i.group_id WHERE i.name ILIKE ? ESCAPE '\\' AND ${live} ORDER BY i.updated_at DESC LIMIT 500`, like)),
    updates: pick(await all(`SELECT u.id uid,u.body,i.id,i.name,i.board_id FROM updates u JOIN items i ON i.id=u.item_id JOIN groups g ON g.id=i.group_id WHERE u.body ILIKE ? ESCAPE '\\' AND ${live} ORDER BY u.created_at DESC LIMIT 200`, like)),
  };
});
route('GET', '/trash', async (ctx) => {
  const { user } = ctx;
  if (user.role === 'viewer') return { boards: [], items: [], groups: [] };
  const mine = new Map((await myBoards(user)).filter((b) => b.access === 'edit').map((b) => [b.id, b.name]));
  const named = (rows) => rows.filter((r) => mine.has(r.board_id)).slice(0, 300).map((r) => ({ ...r, boardName: mine.get(r.board_id) }));
  const gone = await all('SELECT * FROM boards WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC'), can = await core.accessTo(user, gone), own = [];
  for (const b of gone) if (can.has(b.id) && await core.ownsBoard(user, b)) own.push(b);
  return {
    boards: own.map((b) => ({ id: b.id, name: b.name, at: b.deleted_at })),
    groups: named(await all('SELECT id,title AS name,board_id,deleted_at AS at FROM groups WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC')),
    items: named(await all('SELECT id,name,board_id,coalesce(deleted_at,archived_at) AS at,deleted_at IS NULL AS archived FROM items WHERE deleted_at IS NOT NULL OR archived_at IS NOT NULL ORDER BY at DESC LIMIT 2000')),
  };
});
route('POST', '/trash/:id/restore-board', async ({ user, params }) => { const b = await one('SELECT * FROM boards WHERE id=?', params.id); if (!b || !await core.access(user, b)) throw missing('That board'); if (!await core.ownsBoard(user, b)) throw denied(); await run('UPDATE boards SET deleted_at=NULL WHERE id=?', b.id); await touchHome(); });
route('DELETE', '/trash/:kind/:id', async (ctx) => {
  const { user, params } = ctx;
  if (params.kind === 'board') {
    const b = await one('SELECT * FROM boards WHERE id=? AND deleted_at IS NOT NULL', params.id);
    if (!b || !await core.access(user, b)) throw missing('That board');
    if (!await core.ownsBoard(user, b)) throw denied();
    await removeFiles(await all('SELECT f.id FROM files f JOIN items i ON i.id=f.item_id WHERE i.board_id=?', b.id));
    await run('DELETE FROM boards WHERE id=?', b.id);
  } else if (params.kind === 'group') {
    const g = await one('SELECT * FROM groups WHERE id=? AND deleted_at IS NOT NULL', params.id);
    if (!g) throw missing('That group');
    await boardFor(user, g.board_id, 'own');
    await removeFiles(await all('SELECT f.id FROM files f JOIN items i ON i.id=f.item_id WHERE i.group_id=?', g.id));
    await run('DELETE FROM groups WHERE id=?', g.id);
  } else {
    const i = await one('SELECT * FROM items WHERE id=? AND (deleted_at IS NOT NULL OR archived_at IS NOT NULL)', params.id);
    if (!i) throw missing('That task');
    await boardFor(user, i.board_id, 'own');
    await removeFiles(await all('SELECT f.id FROM files f JOIN items i ON i.id=f.item_id WHERE i.id=? OR i.parent_id=?', i.id, i.id));
    await run('DELETE FROM items WHERE id=?', i.id);
  }
});
