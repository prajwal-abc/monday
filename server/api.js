import { scryptSync, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { one, all, run, insert, newId, newToken, hash, getSetting, setSetting, tx } from './db.js';
import { push, online, kick } from './live.js';
import { deliver, sendLater, smtp, baseUrl, appName } from './mail.js';
import { TEMPLATES, COLUMN_TYPES, COMPUTED, COLORS, defaultSettings, label, compileFormula, isDone, dueDay, normalizeValue, isDay, toDay } from '../public/js/shared.js';
import * as core from './core.js';

const { HttpError, bad, denied, missing, text, boardFor, itemFor, columnsOf, groupsOf, liveItems, columnIn, groupIn, touchBoard, touchHome, log } = core;
const DAY = 864e5;
export const routes = [];
/** opts.open: no sign-in needed. opts.raw: the handler reads the request itself. */
const route = (method, pattern, fn, opts = {}) => routes.push({ method, re: new RegExp('^/api' + pattern.replace(/:(\w+)/g, '(?<$1>[\\w-]+)') + '$'), fn, ...opts });

// ---------- Passwords, sessions, limits ----------
const hashPw = (pw) => { const salt = randomBytes(16); return `${salt.toString('hex')}:${scryptSync(pw, salt, 64).toString('hex')}`; };
const checkPw = (pw, stored) => { const [s, h] = stored.split(':'); return timingSafeEqual(scryptSync(pw, Buffer.from(s, 'hex'), 64), Buffer.from(h, 'hex')); };
const DUMMY = hashPw(randomBytes(8).toString('hex'));
const password = (v) => { if (typeof v !== 'string' || v.length < 8) throw bad('Use a password of at least 8 characters.'); if (v.length > 200) throw bad('That password is too long.'); return v; };
const emailAddr = (v) => { const s = text(v, 254).toLowerCase(); if (!/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(s)) throw bad(s ? `"${s}" isn't a valid email address.` : 'Enter an email address.'); return s; };
const hits = new Map();
function limit(key, max, ms) {
  const now = Date.now(), h = (hits.get(key) || []).filter((t) => t > now - ms);
  if (h.length >= max) throw new HttpError(429, 'Too many attempts. Wait a few minutes and try again.');
  h.push(now); hits.set(key, h);
}
setInterval(() => { for (const [k, h] of hits) if (h.at(-1) < Date.now() - 36e5) hits.delete(k); }, 6e5).unref();

function signIn(ctx, userId) {
  const token = newToken();
  insert('sessions', { token: hash(token), user_id: userId, expires_at: Date.now() + 30 * DAY });
  run('DELETE FROM sessions WHERE expires_at<?', Date.now());
  ctx.cookie(token, 30 * DAY);
}
export function userFromToken(token) {
  if (!token) return null;
  const u = one("SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires_at>? AND u.status='active'", hash(token), Date.now());
  if (u && (u.last_seen ?? 0) < Date.now() - 60000) run('UPDATE users SET last_seen=? WHERE id=?', Date.now(), u.id);
  return u ?? null;
}
const admin = (ctx) => { if (ctx.user.role !== 'admin') throw denied('Only an admin can do that.'); };
const maker = (ctx) => { if (!['admin', 'member'].includes(ctx.user.role)) throw denied(); };
const safeUser = (u, full = true) => ({ id: u.id, name: u.name, title: u.title, color: u.color, role: u.role, status: u.status, ...(full ? { email: u.email, last_seen: u.last_seen } : {}) });
const addUser = ({ email, name, pw, role }) => {
  const u = { id: newId(), email, name, title: '', color: COLORS[one('SELECT count(*) n FROM users').n % 10], password: hashPw(pw), role, status: 'active', prefs: '{}', created_at: Date.now(), last_seen: Date.now() };
  insert('users', u);
  return u;
};

route('GET', '/boot', ({ user }) => {
  const app = { name: appName() };
  if (!user) return { me: null, setup: !one('SELECT 1 x FROM users LIMIT 1'), needCode: !!config.setupCode, app };
  const boards = all('SELECT id,workspace_id,name,description,privacy,created_by,created_at FROM boards WHERE deleted_at IS NULL ORDER BY created_at').filter((b) => core.access(user, b));
  const guest = user.role === 'guest';
  const spaces = all('SELECT * FROM workspaces ORDER BY position');
  return {
    me: { ...safeUser(user), prefs: JSON.parse(user.prefs) }, app: { ...app, url: baseUrl(), mail: !!smtp()?.host },
    users: all('SELECT * FROM users ORDER BY name COLLATE NOCASE').map((u) => safeUser(u, !guest)),
    workspaces: guest ? spaces.filter((w) => boards.some((b) => b.workspace_id === w.id)) : spaces, boards,
    favorites: all('SELECT board_id FROM favorites WHERE user_id=?', user.id).map((r) => r.board_id),
    dashboards: guest ? [] : all('SELECT id,name,created_by FROM dashboards ORDER BY created_at'),
    unread: one('SELECT count(*) n FROM notifications WHERE user_id=? AND read_at IS NULL', user.id).n, online: online(),
  };
}, { open: true });

// ---------- Sign up, in and out ----------
route('POST', '/auth/setup', (ctx) => {
  limit('setup:' + ctx.ip, 20, 6e5);
  const b = ctx.body;
  if (one('SELECT 1 x FROM users LIMIT 1')) throw denied('This app is already set up. Ask an admin for an invitation.');
  if (config.setupCode && b.code !== config.setupCode) throw denied("That setup code isn't right.");
  const u = addUser({ email: emailAddr(b.email), name: text(b.name, 80, 'your name'), pw: password(b.password), role: 'admin' });
  if (text(b.team, 60)) setSetting('teamName', text(b.team, 60));
  const w = { id: newId(), name: text(b.team, 60) || 'Main workspace', color: COLORS[0], position: 0 };
  insert('workspaces', w);
  const board = core.buildBoard({ workspaceId: w.id, name: b.samples ? 'Example: creative projects' : 'First board', privacy: 'open', template: b.samples ? TEMPLATES.creative : TEMPLATES.blank }, u, !!b.samples);
  signIn(ctx, u.id);
  return { board };
}, { open: true });
route('POST', '/auth/login', (ctx) => {
  const email = text(ctx.body.email, 254).toLowerCase();
  limit(`login:${ctx.ip}:${email}`, 10, 9e5); limit('login:' + ctx.ip, 60, 9e5);
  const u = one("SELECT * FROM users WHERE email=? AND status='active'", email);
  if (!checkPw(String(ctx.body.password ?? '').slice(0, 200), u?.password ?? DUMMY) || !u) throw new HttpError(401, "That email and password don't match.");
  signIn(ctx, u.id);
}, { open: true });
route('POST', '/auth/logout', (ctx) => { if (ctx.token) run('DELETE FROM sessions WHERE token=?', hash(ctx.token)); ctx.cookie('', 0); }, { open: true });
const resetLink = (userId) => {
  const token = newToken();
  run('DELETE FROM resets WHERE user_id=?', userId);
  insert('resets', { token: hash(token), user_id: userId, expires_at: Date.now() + DAY });
  return `${baseUrl()}/reset/${token}`;
};
route('POST', '/auth/forgot', (ctx) => {
  const email = emailAddr(ctx.body.email);
  limit('forgot:' + ctx.ip, 10, 36e5); limit('forgot:' + email, 3, 36e5);
  const u = one("SELECT * FROM users WHERE email=? AND status='active'", email);
  if (u && smtp()?.host) sendLater({ to: u.email, subject: `Reset your ${appName()} password`, lines: ['Use the button below to choose a new password. The link works for 24 hours.', "If you didn't ask for this, you can ignore this email."], button: { text: 'Choose a new password', url: resetLink(u.id) } });
  return { mail: !!smtp()?.host };
}, { open: true });
route('POST', '/auth/reset', (ctx) => {
  limit('reset:' + ctx.ip, 20, 9e5);
  const r = one('SELECT * FROM resets WHERE token=? AND expires_at>?', hash(String(ctx.body.token ?? '')), Date.now());
  if (!r) throw bad('This reset link has expired or was already used. Ask for a new one.');
  run('UPDATE users SET password=? WHERE id=?', hashPw(password(ctx.body.password)), r.user_id);
  run('DELETE FROM resets WHERE user_id=?', r.user_id); run('DELETE FROM sessions WHERE user_id=?', r.user_id);
  signIn(ctx, r.user_id);
}, { open: true });

// ---------- Invitations ----------
const ROLES = ['admin', 'member', 'viewer', 'guest'];
const inviteBy = (token) => one('SELECT * FROM invites WHERE token=? AND expires_at>?', hash(String(token ?? '')), Date.now());
route('GET', '/invite/:token', ({ params }) => {
  const i = inviteBy(params.token);
  if (!i) throw missing('That invitation');
  return { email: i.email, role: i.role, by: core.getUser(i.invited_by)?.name, team: getSetting('teamName') || appName() };
}, { open: true });
route('POST', '/invite/:token', (ctx) => {
  limit('accept:' + ctx.ip, 20, 9e5);
  const i = inviteBy(ctx.params.token);
  if (!i) throw missing('That invitation');
  if (one('SELECT 1 x FROM users WHERE email=?', i.email)) throw bad('You already have an account. Sign in instead.');
  const u = addUser({ email: i.email, name: text(ctx.body.name, 80, 'your name'), pw: password(ctx.body.password), role: i.role });
  for (const x of all('SELECT * FROM invites WHERE email=?', i.email)) if (x.board_id && one('SELECT 1 x FROM boards WHERE id=?', x.board_id)) run('INSERT OR IGNORE INTO board_members(board_id,user_id,role) VALUES(?,?,?)', x.board_id, u.id, 'editor');
  run('DELETE FROM invites WHERE email=?', i.email);
  if (i.invited_by) core.notify(i.invited_by, { kind: 'joined', text: `${u.name} accepted your invitation and joined the team`, actorId: u.id });
  signIn(ctx, u.id); touchHome();
  return { board: i.board_id };
}, { open: true });
async function sendInvite(inv, token, from) {
  const link = `${baseUrl()}/invite/${token}`;
  const team = getSetting('teamName') || appName();
  const r = await deliver({ to: inv.email, subject: `${from.name} invited you to ${team} on ${appName()}`, lines: [`${from.name} invited you to work with ${team} on ${appName()}, where the team plans projects and tracks tasks.`, 'The link works for 14 days.'], button: { text: 'Accept invitation', url: link } });
  return { id: inv.id, email: inv.email, link, ...r };
}
route('GET', '/invites', (ctx) => { admin(ctx); return all('SELECT id,email,role,board_id,invited_by,created_at,expires_at FROM invites ORDER BY created_at DESC'); });
route('POST', '/invites', async (ctx) => {
  maker(ctx);
  const { body: b, user } = ctx;
  const board = b.board ? boardFor(user, b.board, 'edit') : null;
  const role = ROLES.includes(b.role) ? b.role : 'member';
  if (user.role !== 'admin' && !(role === 'member' || role === 'viewer' || role === 'guest')) throw denied('Only an admin can invite another admin.');
  if (role === 'guest' && !board) throw bad('Choose the board this guest should see.');
  const emails = [...new Set((Array.isArray(b.emails) ? b.emails : String(b.emails ?? '').split(/[\s,;]+/)).filter(Boolean).map(emailAddr))];
  if (!emails.length) throw bad('Enter at least one email address.');
  if (emails.length > 50) throw bad('Invite up to 50 people at a time.');
  limit('invite:' + user.id, 200, DAY);
  const made = tx(() => emails.map((email) => {
    const u = one('SELECT * FROM users WHERE email=?', email);
    if (u) {
      if (u.status !== 'active') return { email, status: 'inactive' };
      if (!board) return { email, status: 'member' };
      if (!one('SELECT 1 x FROM board_members WHERE board_id=? AND user_id=?', board.id, u.id)) {
        insert('board_members', { board_id: board.id, user_id: u.id, role: 'editor' });
        core.notify(u.id, { kind: 'board', text: `${user.name} added you to ${board.name}`, boardId: board.id, actorId: user.id, email: true });
      }
      return { email, status: 'added' };
    }
    const token = newToken();
    run('DELETE FROM invites WHERE email=? AND board_id IS ?', email, board?.id ?? null);
    const inv = { id: newId(), email, role, token: hash(token), board_id: board?.id, invited_by: user.id, created_at: Date.now(), expires_at: Date.now() + 14 * DAY };
    insert('invites', inv);
    return { inv, token };
  }));
  if (board) touchBoard(board.id);
  touchHome();
  return Promise.all(made.map((m) => (m.inv ? sendInvite(m.inv, m.token, user) : m)));
}, { async: true });
route('POST', '/invites/:id/resend', async (ctx) => {
  admin(ctx);
  const inv = one('SELECT * FROM invites WHERE id=?', ctx.params.id);
  if (!inv) throw missing('That invitation');
  const token = newToken();
  run('UPDATE invites SET token=?, expires_at=? WHERE id=?', hash(token), Date.now() + 14 * DAY, inv.id);
  return sendInvite(inv, token, ctx.user);
}, { async: true });
route('DELETE', '/invites/:id', (ctx) => { admin(ctx); run('DELETE FROM invites WHERE id=?', ctx.params.id); });

// ---------- People ----------
route('PATCH', '/me', ({ user, body: b }) => {
  const prefs = JSON.parse(user.prefs);
  for (const k of ['emailAssigned', 'emailMentions', 'emailDue']) if (typeof b.prefs?.[k] === 'boolean') prefs[k] = b.prefs[k];
  if (['light', 'dark', 'auto'].includes(b.prefs?.theme)) prefs.theme = b.prefs.theme;
  run('UPDATE users SET name=?, title=?, color=?, prefs=? WHERE id=?', b.name === undefined ? user.name : text(b.name, 80, 'your name'), b.title === undefined ? user.title : text(b.title, 80), COLORS.includes(b.color) ? b.color : user.color, JSON.stringify(prefs), user.id);
  touchHome();
});
route('POST', '/me/password', (ctx) => {
  limit('pw:' + ctx.user.id, 10, 9e5);
  if (!checkPw(String(ctx.body.current ?? '').slice(0, 200), ctx.user.password)) throw bad("Your current password isn't right.");
  run('UPDATE users SET password=? WHERE id=?', hashPw(password(ctx.body.password)), ctx.user.id);
  run('DELETE FROM sessions WHERE user_id=? AND token<>?', ctx.user.id, hash(ctx.token));
});
route('PATCH', '/users/:id', (ctx) => {
  admin(ctx);
  const u = core.getUser(ctx.params.id);
  if (!u) throw missing('That person');
  const role = ROLES.includes(ctx.body.role) ? ctx.body.role : u.role;
  const status = ['active', 'disabled'].includes(ctx.body.status) ? ctx.body.status : u.status;
  if (u.role === 'admin' && u.status === 'active' && (role !== 'admin' || status !== 'active') && one("SELECT count(*) n FROM users WHERE role='admin' AND status='active'").n < 2) throw bad('The team needs at least one admin. Make someone else an admin first.');
  run('UPDATE users SET role=?, status=? WHERE id=?', role, status, u.id);
  if (status !== 'active') { run('DELETE FROM sessions WHERE user_id=?', u.id); kick(u.id); }
  touchHome();
});
route('POST', '/users/:id/reset-link', (ctx) => {
  admin(ctx);
  const u = core.getUser(ctx.params.id);
  if (!u || u.status !== 'active') throw missing('That person');
  return { link: resetLink(u.id) };
});

// ---------- App settings ----------
route('GET', '/settings', (ctx) => {
  admin(ctx);
  const s = smtp();
  return { appName: appName(), teamName: getSetting('teamName') || '', appUrl: baseUrl(), urlLocked: !!config.appUrl, mailLocked: !!config.smtp, smtp: s ? { host: s.host, port: s.port, user: s.user, from: s.from, hasPass: !!s.pass } : null, emails: all('SELECT * FROM emails ORDER BY id DESC LIMIT 30') };
});
route('PATCH', '/settings', (ctx) => {
  admin(ctx);
  const b = ctx.body;
  if (b.appName !== undefined) setSetting('appName', text(b.appName, 40, 'an app name'));
  if (b.teamName !== undefined) setSetting('teamName', text(b.teamName, 60));
  if (b.appUrl !== undefined && !config.appUrl) {
    const u = text(b.appUrl, 300).replace(/\/+$/, '');
    if (u && !/^https?:\/\/[^\s/]+$/.test(u)) throw bad('Enter the web address like https://work.example.com');
    setSetting('appUrl', u);
  }
  if (b.smtp !== undefined && !config.smtp) {
    if (!b.smtp?.host) setSetting('smtp', null);
    else {
      const port = Number(b.smtp.port) || 587, from = text(b.smtp.from, 254) || text(b.smtp.user, 254);
      emailAddr(from);
      const old = getSetting('smtp');
      // A saved password only carries over to the same server, so it can't be sent to a different one.
      const keep = old && old.host === text(b.smtp.host, 254) && old.user === text(b.smtp.user, 254) ? old.pass : '';
      setSetting('smtp', { host: text(b.smtp.host, 254), port, user: text(b.smtp.user, 254), from, pass: b.smtp.pass ? String(b.smtp.pass).slice(0, 500) : keep });
    }
  }
  touchHome();
});
route('POST', '/settings/test-email', async (ctx) => {
  admin(ctx); limit('testmail:' + ctx.user.id, 10, 6e5);
  return deliver({ to: ctx.user.email, subject: `${appName()} test email`, lines: ['Email is working. Invitations and notifications will now be sent.'] });
}, { async: true });

// ---------- Workspaces ----------
route('POST', '/workspaces', (ctx) => { maker(ctx); const w = { id: newId(), name: text(ctx.body.name, 60, 'a workspace name'), color: COLORS.includes(ctx.body.color) ? ctx.body.color : COLORS[one('SELECT count(*) n FROM workspaces').n % 10], position: Date.now() }; insert('workspaces', w); touchHome(); return w; });
route('PATCH', '/workspaces/:id', (ctx) => { maker(ctx); run('UPDATE workspaces SET name=?, color=coalesce(?,color) WHERE id=?', text(ctx.body.name, 60, 'a workspace name'), COLORS.includes(ctx.body.color) ? ctx.body.color : null, ctx.params.id); touchHome(); });
route('DELETE', '/workspaces/:id', (ctx) => {
  admin(ctx);
  if (one('SELECT 1 x FROM boards WHERE workspace_id=?', ctx.params.id)) throw bad('Move or permanently delete the boards in this workspace first, including any in the trash.');
  if (one('SELECT count(*) n FROM workspaces').n < 2) throw bad('You need at least one workspace.');
  run('DELETE FROM workspaces WHERE id=?', ctx.params.id); touchHome();
});

// ---------- Boards ----------
route('GET', '/boards/:id', ({ user, params }) => {
  const board = boardFor(user, params.id);
  const items = liveItems(board.id);
  const count = Object.fromEntries(all('SELECT u.item_id i,count(*) n FROM updates u JOIN items t ON t.id=u.item_id WHERE t.board_id=? GROUP BY u.item_id', board.id).map((r) => [r.i, r.n]));
  return {
    board: { ...board, access: core.access(user, board), own: core.ownsBoard(user, board) && user.role !== 'viewer' },
    columns: columnsOf(board.id), groups: groupsOf(board.id), items: items.map((i) => ({ ...i, updates: count[i.id] || 0 })),
    files: all('SELECT f.id,f.item_id,f.column_id,f.name,f.mime,f.size,f.user_id,f.created_at FROM files f JOIN items i ON i.id=f.item_id WHERE i.board_id=? ORDER BY f.created_at', board.id),
    views: all('SELECT * FROM views WHERE board_id=? ORDER BY position', board.id).map((v) => ({ ...v, config: JSON.parse(v.config) })),
    members: all('SELECT user_id,role FROM board_members WHERE board_id=?', board.id),
    automations: all('SELECT * FROM automations WHERE board_id=? ORDER BY created_at', board.id).map((a) => ({ ...a, trigger: JSON.parse(a.trigger), condition: a.condition ? JSON.parse(a.condition) : null, actions: JSON.parse(a.actions) })),
  };
});
route('POST', '/boards', (ctx) => {
  maker(ctx);
  const b = ctx.body;
  if (!one('SELECT 1 x FROM workspaces WHERE id=?', b.workspace ?? '')) throw missing('That workspace');
  const template = Object.hasOwn(TEMPLATES, b.template) ? TEMPLATES[b.template] : TEMPLATES.blank;
  const id = core.buildBoard({ workspaceId: b.workspace, name: text(b.name, 120, 'a board name'), privacy: b.privacy === 'private' ? 'private' : 'open', template }, ctx.user, !!b.samples);
  touchHome();
  return { id };
});
route('PATCH', '/boards/:id', ({ user, params, body: b }) => {
  const board = boardFor(user, params.id, b.privacy || b.workspace ? 'own' : 'edit');
  if (b.workspace && !one('SELECT 1 x FROM workspaces WHERE id=?', b.workspace)) throw missing('That workspace');
  run('UPDATE boards SET name=?, description=?, privacy=?, workspace_id=? WHERE id=?', b.name === undefined ? board.name : text(b.name, 120, 'a board name'), b.description === undefined ? board.description : text(b.description, 2000), ['open', 'private'].includes(b.privacy) ? b.privacy : board.privacy, b.workspace || board.workspace_id, board.id);
  if (b.privacy === 'private') run('INSERT OR IGNORE INTO board_members(board_id,user_id,role) VALUES(?,?,?)', board.id, user.id, 'owner');
  touchBoard(board.id); touchHome();
});
route('DELETE', '/boards/:id', ({ user, params }) => { const b = boardFor(user, params.id, 'own'); push({ type: 'board', id: b.id }, (u) => core.canSee(u, b.id)); run('UPDATE boards SET deleted_at=? WHERE id=?', Date.now(), b.id); touchHome(); });
route('POST', '/boards/:id/duplicate', (ctx) => {
  maker(ctx);
  const src = boardFor(ctx.user, ctx.params.id), withItems = !!ctx.body.items;
  // Ids are long and random, so swapping them in the JSON text is safe and catches every reference.
  const map = new Map();
  const fresh = (id) => { if (!map.has(id)) map.set(id, newId()); return map.get(id); };
  const cols = columnsOf(src.id), groups = groupsOf(src.id), items = withItems ? liveItems(src.id) : [];
  for (const x of [src, ...cols, ...groups, ...items]) fresh(x.id);
  const swap = (o) => JSON.parse(JSON.stringify(o).replace(/"([\w-]{12})"/g, (m, id) => (map.has(id) ? `"${map.get(id)}"` : m)));
  const now = Date.now();
  insert('boards', { ...swap(src), name: `${src.name} (copy)`, created_by: ctx.user.id, created_at: now });
  const id = map.get(src.id);
  insert('board_members', { board_id: id, user_id: ctx.user.id, role: 'owner' });
  for (const c of cols) insert('columns', swap(c));
  for (const g of groups) insert('groups', swap(g));
  for (const i of [...items.filter((x) => !x.parent_id), ...items.filter((x) => x.parent_id)]) insert('items', { ...swap(i), created_by: ctx.user.id, created_at: now, updated_by: ctx.user.id, updated_at: now });
  for (const v of all('SELECT * FROM views WHERE board_id=?', src.id)) insert('views', { ...v, id: newId(), board_id: id, config: swap(JSON.parse(v.config)), form_token: v.type === 'form' ? newToken().slice(0, 22) : null });
  for (const a of all('SELECT * FROM automations WHERE board_id=?', src.id)) insert('automations', { ...a, id: newId(), board_id: id, trigger: swap(JSON.parse(a.trigger)), condition: a.condition ? swap(JSON.parse(a.condition)) : null, actions: swap(JSON.parse(a.actions)), runs: 0, last_run: null, created_by: ctx.user.id, created_at: now });
  touchHome();
  return { id };
});
route('POST', '/boards/:id/favorite', ({ user, params, body }) => {
  const b = boardFor(user, params.id);
  if (body.on) run('INSERT OR IGNORE INTO favorites(user_id,board_id) VALUES(?,?)', user.id, b.id); else run('DELETE FROM favorites WHERE user_id=? AND board_id=?', user.id, b.id);
  push({ type: 'home' }, (u) => u === user.id);
});
route('PUT', '/boards/:id/members/:user', ({ user, params, body }) => {
  const b = boardFor(user, params.id, 'edit');
  if (!core.getUser(params.user)) throw missing('That person');
  const role = ['owner', 'editor', 'viewer'].includes(body.role) ? body.role : 'editor';
  const cur = one('SELECT role FROM board_members WHERE board_id=? AND user_id=?', b.id, params.user);
  if ((role === 'owner' || cur) && !core.ownsBoard(user, b)) throw denied('Only the board owner or an admin can change board roles.');
  run('INSERT INTO board_members(board_id,user_id,role) VALUES(?,?,?) ON CONFLICT DO UPDATE SET role=excluded.role', b.id, params.user, role);
  if (!cur) core.notify(params.user, { kind: 'board', text: `${user.name} added you to ${b.name}`, boardId: b.id, actorId: user.id, email: true });
  touchBoard(b.id); touchHome();
});
route('DELETE', '/boards/:id/members/:user', ({ user, params }) => {
  const b = boardFor(user, params.id);
  if (params.user !== user.id && !core.ownsBoard(user, b)) throw denied('Only the board owner or an admin can remove people.');
  if (!one("SELECT 1 x FROM board_members WHERE board_id=? AND role='owner' AND user_id<>?", b.id, params.user) && b.privacy === 'private') throw bad('A private board needs an owner. Make someone else the owner first.');
  run('DELETE FROM board_members WHERE board_id=? AND user_id=?', b.id, params.user);
  touchHome(); touchBoard(b.id);
});
route('GET', '/boards/:id/activity', ({ user, params, query }) => {
  const b = boardFor(user, params.id);
  return all('SELECT * FROM activity WHERE board_id=? AND id<? ORDER BY id DESC LIMIT 60', b.id, Number(query.get('before')) || Number.MAX_SAFE_INTEGER);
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
const uniqueTitle = (boardId, title, selfId) => { if (columnsOf(boardId).some((c) => c.id !== selfId && c.title.toLowerCase() === title.toLowerCase())) throw bad(`There's already a column called ${title}.`); return title; };
route('POST', '/boards/:id/columns', ({ user, params, body: b }) => {
  const board = boardFor(user, params.id, 'edit');
  if (!Object.hasOwn(COLUMN_TYPES, b.type)) throw bad('Choose a column type.');
  if (columnsOf(board.id).length >= 60) throw bad('A board can have up to 60 columns.');
  let title = text(b.title, 60).replace(/[{}]/g, '') || COLUMN_TYPES[b.type].name;
  if (!b.title) { const base = title; for (let i = 2; columnsOf(board.id).some((c) => c.title.toLowerCase() === title.toLowerCase()); i++) title = `${base} ${i}`; }
  const c = core.addColumn(board.id, b.type, uniqueTitle(board.id, title), cleanSettings(b.type, b.settings || defaultSettings(b.type)));
  log(board.id, 'column_added', { user, now: title }); touchBoard(board.id);
  return c;
});
route('PATCH', '/boards/:id/columns/:col', ({ user, params, body: b }) => {
  const board = boardFor(user, params.id, 'edit'), c = columnIn(board.id, params.col);
  let title = c.title;
  if (b.title !== undefined) {
    title = uniqueTitle(board.id, text(b.title, 60, 'a column name').replace(/[{}]/g, ''), c.id);
    if (title !== c.title) for (const f of columnsOf(board.id)) if (f.type === 'formula' && f.settings.formula.includes(`{${c.title}}`)) run('UPDATE columns SET settings=? WHERE id=?', JSON.stringify({ formula: f.settings.formula.replaceAll(`{${c.title}}`, `{${title}}`) }), f.id);
  }
  const settings = b.settings ? cleanSettings(c.type, b.settings) : columnIn(board.id, c.id).settings;
  if (b.settings && c.type === 'status') {
    const gone = c.settings.labels.filter((l) => !settings.labels.some((x) => x.id === l.id)).map((l) => l.id);
    if (gone.length && liveItems(board.id).some((i) => gone.includes(i.vals[c.id]))) throw bad('A label you removed is still used by some tasks. Change those tasks first.');
  }
  const width = Number.isFinite(b.width) ? Math.max(70, Math.min(600, Math.round(b.width))) : c.width;
  run('UPDATE columns SET title=?, settings=?, width=? WHERE id=?', title, JSON.stringify(settings), width, c.id);
  if (b.before !== undefined) {
    const ids = columnsOf(board.id).map((x) => x.id).filter((x) => x !== c.id), at = ids.indexOf(b.before);
    ids.splice(at < 0 ? ids.length : at, 0, c.id);
    ids.forEach((id, i) => run('UPDATE columns SET position=? WHERE id=?', i, id));
  }
  touchBoard(board.id);
});
route('DELETE', '/boards/:id/columns/:col', ({ user, params }) => { const b = boardFor(user, params.id, 'edit'), c = columnIn(b.id, params.col); run('UPDATE columns SET deleted_at=? WHERE id=?', Date.now(), c.id); log(b.id, 'column_deleted', { user, old: c.title }); touchBoard(b.id); });
route('POST', '/boards/:id/columns/:col/restore', ({ user, params }) => { const b = boardFor(user, params.id, 'edit'); run('UPDATE columns SET deleted_at=NULL WHERE id=? AND board_id=?', params.col, b.id); touchBoard(b.id); });
route('POST', '/boards/:id/groups', ({ user, params, body }) => { const b = boardFor(user, params.id, 'edit'); const g = core.addGroup(b.id, text(body.title, 120) || 'New group', COLORS.includes(body.color) ? body.color : null, !!body.top); log(b.id, 'group_added', { user, now: g.title }); touchBoard(b.id); return g; });
route('PATCH', '/boards/:id/groups/:group', ({ user, params, body: b }) => {
  const board = boardFor(user, params.id, 'edit'), g = groupIn(board.id, params.group);
  run('UPDATE groups SET title=?, color=? WHERE id=?', b.title === undefined ? g.title : text(b.title, 120, 'a group name'), COLORS.includes(b.color) ? b.color : g.color, g.id);
  if (b.move) {
    const ids = groupsOf(board.id).map((x) => x.id), i = ids.indexOf(g.id), j = i + (b.move < 0 ? -1 : 1);
    if (j >= 0 && j < ids.length) { [ids[i], ids[j]] = [ids[j], ids[i]]; ids.forEach((id, n) => run('UPDATE groups SET position=? WHERE id=?', n, id)); }
  }
  touchBoard(board.id);
});
route('DELETE', '/boards/:id/groups/:group', ({ user, params }) => {
  const b = boardFor(user, params.id, 'edit'), g = groupIn(b.id, params.group);
  if (groupsOf(b.id).length < 2) throw bad('A board needs at least one group.');
  run('UPDATE groups SET deleted_at=? WHERE id=?', Date.now(), g.id); log(b.id, 'group_deleted', { user, old: g.title }); touchBoard(b.id);
});
route('POST', '/boards/:id/groups/:group/restore', ({ user, params }) => { const b = boardFor(user, params.id, 'edit'); run('UPDATE groups SET deleted_at=NULL WHERE id=? AND board_id=?', params.group, b.id); touchBoard(b.id); });

// ---------- Tasks ----------
route('POST', '/boards/:id/items', ({ user, params, body: b }) => { const board = boardFor(user, params.id, 'edit'); return core.createItem(board.id, { name: b.name, groupId: b.group, parentId: b.parent, vals: b.vals && typeof b.vals === 'object' ? b.vals : {}, top: !!b.top }, user); });
route('PATCH', '/items/:id', ({ user, params, body: b }) => {
  const item = itemFor(user, params.id, 'edit');
  if (b.name !== undefined) core.renameItem(item, b.name, user);
  for (const [id, v] of Object.entries(b.vals || {})) {
    const col = columnIn(item.board_id, id);
    // The timer has its own route; here people can only correct the total.
    core.setValue(item, col, col.type === 'time' && v ? { total: v.total, running: item.vals[id]?.running } : v, user);
  }
  if (b.group !== undefined || b.before !== undefined) core.moveItem(item, b.group ?? item.group_id, b.before, user);
});
route('POST', '/items/:id/timer', ({ user, params, body }) => {
  const item = itemFor(user, params.id, 'edit'), col = columnIn(item.board_id, body.col);
  if (col.type !== 'time') throw bad("That isn't a time tracking column.");
  const v = item.vals[col.id] || { total: 0, running: null };
  if (body.on && !v.running) core.setValue(item, col, { total: v.total, running: { by: user.id, since: Date.now() } }, user);
  if (!body.on && v.running) core.setValue(item, col, { total: v.total + (Date.now() - v.running.since) / 1000, running: null }, user);
});
route('POST', '/items/bulk', ({ user, body: b }) => {
  const ids = Array.isArray(b.ids) ? b.ids.slice(0, 2000) : [];
  const items = ids.map((id) => itemFor(user, id, 'edit'));
  for (const it of items) {
    if (b.action === 'delete') core.stampItem(it, 'deleted_at', true, user);
    else if (b.action === 'archive') core.stampItem(it, 'archived_at', true, user);
    else if (b.action === 'duplicate') core.copyItem(it, user);
    else if (b.action === 'move') core.moveItem(it, b.group, null, user);
    else if (b.action === 'value') core.setValue(it, columnIn(it.board_id, b.col), b.value, user);
    else throw bad('Choose an action.');
  }
});
route('POST', '/items/restore', ({ user, body }) => {
  for (const id of (Array.isArray(body.ids) ? body.ids : []).slice(0, 2000)) {
    const it = one('SELECT * FROM items WHERE id=?', String(id));
    if (!it) continue;
    boardFor(user, it.board_id, 'edit');
    if (it.deleted_at) core.stampItem(it, 'deleted_at', false, user);
    if (it.archived_at) core.stampItem(it, 'archived_at', false, user);
  }
});
route('GET', '/items/:id', ({ user, params }) => {
  const item = itemFor(user, params.id);
  return {
    updates: all('SELECT * FROM updates WHERE item_id=? ORDER BY created_at', item.id).map((u) => ({ ...u, likes: JSON.parse(u.likes), mentions: JSON.parse(u.mentions) })),
    activity: all('SELECT * FROM activity WHERE item_id=? ORDER BY id DESC LIMIT 200', item.id),
  };
});
route('POST', '/items/:id/updates', ({ user, params, body: b }) => {
  const item = itemFor(user, params.id); // people with view access may comment
  const body = text(b.body, 10000, 'an update');
  const parent = b.parent ? one('SELECT * FROM updates WHERE id=? AND item_id=?', b.parent, item.id) : null;
  if (b.parent && !parent) throw missing('That update');
  const names = core.usersById();
  const mentions = [...new Set(Array.isArray(b.mentions) ? b.mentions : [])].filter((id) => names[id] && body.includes('@' + names[id].name)).slice(0, 50);
  insert('updates', { id: newId(), item_id: item.id, parent_id: parent ? parent.parent_id || parent.id : null, user_id: user.id, body, mentions, likes: [], created_at: Date.now() });
  const short = body.length > 200 ? body.slice(0, 200) + '…' : body;
  for (const id of mentions) core.notify(id, { kind: 'mention', text: `${user.name} mentioned you on "${item.name}": ${short}`, boardId: item.board_id, itemId: item.id, actorId: user.id });
  const people = columnsOf(item.board_id).filter((c) => c.type === 'people').flatMap((c) => item.vals[c.id] || []);
  const others = new Set([...people, ...all('SELECT DISTINCT user_id FROM updates WHERE item_id=?', item.id).map((r) => r.user_id)]);
  for (const id of others) if (!mentions.includes(id)) core.notify(id, { kind: 'reply', text: `${user.name} posted on "${item.name}": ${short}`, boardId: item.board_id, itemId: item.id, actorId: user.id });
  log(item.board_id, 'update', { item, user, now: short }); touchBoard(item.board_id);
});
const updateFor = (user, id) => { const u = one('SELECT * FROM updates WHERE id=?', id); if (!u) throw missing('That update'); return { u, item: itemFor(user, u.item_id) }; };
route('PATCH', '/updates/:id', ({ user, params, body }) => { const { u, item } = updateFor(user, params.id); if (u.user_id !== user.id) throw denied('You can only edit your own updates.'); run('UPDATE updates SET body=?, edited_at=? WHERE id=?', text(body.body, 10000, 'an update'), Date.now(), u.id); touchBoard(item.board_id); });
route('DELETE', '/updates/:id', ({ user, params }) => { const { u, item } = updateFor(user, params.id); if (u.user_id !== user.id && user.role !== 'admin') throw denied('You can only delete your own updates.'); run('DELETE FROM updates WHERE id=?', u.id); touchBoard(item.board_id); });
route('POST', '/updates/:id/like', ({ user, params }) => { const { u, item } = updateFor(user, params.id); const l = JSON.parse(u.likes); run('UPDATE updates SET likes=? WHERE id=?', JSON.stringify(l.includes(user.id) ? l.filter((x) => x !== user.id) : [...l, user.id]), u.id); touchBoard(item.board_id); });

// ---------- Files ----------
const filePath = (id) => path.join(config.dataDir, 'uploads', id);
const removeFiles = (rows) => { for (const f of rows) { run('DELETE FROM files WHERE id=?', f.id); fs.rm(filePath(f.id), { force: true }, () => {}); } };
route('POST', '/items/:id/files', async (ctx) => {
  const item = itemFor(ctx.user, ctx.params.id, 'edit');
  const col = ctx.query.get('col');
  if (col && columnIn(item.board_id, col).type !== 'file') throw bad("That isn't a files column.");
  const name = text(path.basename((ctx.query.get('name') || 'file').replace(/\\/g, '/')).replace(/[\x00-\x1f]/g, ''), 200) || 'file';
  const id = newId(), tmp = filePath(id);
  const out = fs.createWriteStream(tmp, { flags: 'wx' });
  let size = 0;
  try {
    for await (const chunk of ctx.req) {
      size += chunk.length;
      if (size > config.maxUpload) throw new HttpError(413, `Files can be up to ${Math.round(config.maxUpload / 1048576)} MB.`);
      if (!out.write(chunk)) await new Promise((ok, no) => { out.once('drain', ok); out.once('error', no); });
    }
    await new Promise((ok, no) => { out.once('error', no); out.end(ok); });
  } catch (e) { out.destroy(); fs.rm(tmp, { force: true }, () => {}); throw e; }
  tx(() => {
    insert('files', { id, item_id: item.id, column_id: col, name, mime: String(ctx.req.headers['content-type'] || '').slice(0, 100), size, user_id: ctx.user.id, created_at: Date.now() });
    log(item.board_id, 'file_added', { item, user: ctx.user, now: name }); touchBoard(item.board_id);
  });
  return { id };
}, { raw: true, async: true });
const INLINE = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', pdf: 'application/pdf' };
route('GET', '/files/:id', ({ user, params, query, res }) => {
  const f = one('SELECT * FROM files WHERE id=?', params.id);
  if (!f) throw missing('That file');
  itemFor(user, f.item_id);
  const mime = INLINE[f.name.split('.').pop().toLowerCase()];
  const inline = mime && !query.has('download');
  if (!fs.existsSync(filePath(f.id))) throw missing('That file');
  res.writeHead(200, { 'Content-Type': inline ? mime : 'application/octet-stream', 'Content-Length': f.size, 'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16))}`, 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'", 'Cache-Control': 'private, max-age=3600' });
  fs.createReadStream(filePath(f.id)).on('error', () => res.destroy()).pipe(res);
}, { raw: true });
route('DELETE', '/files/:id', ({ user, params }) => { const f = one('SELECT * FROM files WHERE id=?', params.id); if (!f) return; const item = itemFor(user, f.item_id, 'edit'); removeFiles([f]); log(item.board_id, 'file_deleted', { item, user, old: f.name }); touchBoard(item.board_id); });

// ---------- Views, forms, automations ----------
const VIEW_TYPES = ['table', 'kanban', 'calendar', 'timeline', 'chart', 'workload', 'files', 'form'];
const viewConfig = (c) => { const s = JSON.stringify(c && typeof c === 'object' ? c : {}); if (s.length > 20000) throw bad('This view has too many settings.'); return s; };
route('POST', '/boards/:id/views', ({ user, params, body: b }) => {
  const board = boardFor(user, params.id, 'edit');
  if (!VIEW_TYPES.includes(b.type)) throw bad('Choose a view.');
  const v = { id: newId(), board_id: board.id, name: text(b.name, 60) || b.type, type: b.type, config: viewConfig(b.config), position: (one('SELECT max(position) p FROM views WHERE board_id=?', board.id).p ?? 0) + 1, form_token: b.type === 'form' ? newToken().slice(0, 22) : null };
  insert('views', v); touchBoard(board.id);
  return { id: v.id };
});
const viewFor = (user, id) => { const v = one('SELECT * FROM views WHERE id=?', id); if (!v) throw missing('That view'); boardFor(user, v.board_id, 'edit'); return v; };
route('PATCH', '/views/:id', ({ user, params, body: b }) => { const v = viewFor(user, params.id); run('UPDATE views SET name=?, config=? WHERE id=?', b.name === undefined ? v.name : text(b.name, 60, 'a view name'), b.config === undefined ? v.config : viewConfig(b.config), v.id); touchBoard(v.board_id); });
route('DELETE', '/views/:id', ({ user, params }) => { const v = viewFor(user, params.id); if (one('SELECT count(*) n FROM views WHERE board_id=?', v.board_id).n < 2) throw bad('A board needs at least one view.'); run('DELETE FROM views WHERE id=?', v.id); touchBoard(v.board_id); });

const FORM_TYPES = ['text', 'longtext', 'email', 'phone', 'number', 'date', 'link', 'status', 'tags', 'checkbox', 'rating'];
function formFor(token) {
  const v = one("SELECT v.* FROM views v JOIN boards b ON b.id=v.board_id WHERE v.form_token=? AND v.type='form' AND b.deleted_at IS NULL", token);
  const cfg = v && JSON.parse(v.config);
  if (!v || !cfg.open) throw new HttpError(404, "This form isn't accepting responses.");
  const cols = columnsOf(v.board_id);
  const fields = (cfg.fields || []).map((f) => ({ ...f, col: cols.find((c) => c.id === f.id && FORM_TYPES.includes(c.type)) })).filter((f) => f.col);
  return { v, cfg, fields };
}
route('GET', '/form/:token', ({ params }) => { const { cfg, fields } = formFor(params.token); return { title: cfg.title || 'Send a request', about: cfg.about || '', nameLabel: cfg.nameLabel || 'What do you need?', fields: fields.map((f) => ({ id: f.col.id, title: f.col.title, type: f.col.type, required: !!f.required, labels: f.col.settings.labels?.map((l) => ({ id: l.id, name: l.name })) })) }; }, { open: true });
route('POST', '/form/:token', (ctx) => {
  limit('form:' + ctx.ip, 20, 6e5);
  const { v, cfg, fields } = formFor(ctx.params.token);
  if (ctx.body.website) return; // hidden field that only bots fill in
  const vals = {};
  for (const f of fields) {
    let val;
    try { val = normalizeValue(f.col, ctx.body.vals?.[f.col.id]); } catch (e) { throw bad(`${f.col.title}: ${e.message}`); }
    if (val === null && f.required) throw bad(`${f.col.title} is required.`);
    if (val !== null) vals[f.col.id] = val;
  }
  const status = columnsOf(v.board_id).find((c) => c.type === 'status');
  if (status && !vals[status.id] && !fields.some((f) => f.col.id === status.id)) vals[status.id] = status.settings.labels[0].id;
  core.createItem(v.board_id, { name: ctx.body.name, groupId: groupsOf(v.board_id).find((g) => g.id === cfg.group)?.id, vals }, null);
}, { open: true });

route('POST', '/boards/:id/automations', ({ user, params, body }) => { const b = boardFor(user, params.id, 'edit'); if (one('SELECT count(*) n FROM automations WHERE board_id=?', b.id).n >= 50) throw bad('A board can have up to 50 automations.'); const a = { id: newId(), board_id: b.id, ...core.checkAutomation(b.id, body), created_by: user.id, created_at: Date.now() }; insert('automations', a); touchBoard(b.id); return { id: a.id }; });
const autoFor = (user, id) => { const a = one('SELECT * FROM automations WHERE id=?', id); if (!a) throw missing('That automation'); boardFor(user, a.board_id, 'edit'); return a; };
route('PATCH', '/automations/:id', ({ user, params, body: b }) => {
  const a = autoFor(user, params.id);
  if (b.enabled !== undefined) run('UPDATE automations SET enabled=? WHERE id=?', b.enabled ? 1 : 0, a.id);
  if (b.trigger) { const c = core.checkAutomation(a.board_id, b); run('UPDATE automations SET trigger=?, condition=?, actions=? WHERE id=?', JSON.stringify(c.trigger), c.condition ? JSON.stringify(c.condition) : null, JSON.stringify(c.actions), a.id); }
  touchBoard(a.board_id);
});
route('DELETE', '/automations/:id', ({ user, params }) => { const a = autoFor(user, params.id); run('DELETE FROM automations WHERE id=?', a.id); touchBoard(a.board_id); });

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
route('POST', '/boards/:id/import', ({ user, params, body: b }) => {
  const board = boardFor(user, params.id, 'edit');
  const headers = Array.isArray(b.headers) ? b.headers.slice(0, 60).map((h) => text(String(h ?? ''), 60).replace(/[{}]/g, '')) : [];
  const rows = Array.isArray(b.rows) ? b.rows : [];
  if (!headers.length || !rows.length) throw bad('That file has no rows to import.');
  if (rows.length > 5000) throw bad('Import up to 5,000 rows at a time.');
  const find = (...names) => headers.findIndex((h) => names.includes(h.toLowerCase()));
  let nameAt = find('name', 'task', 'item', 'title', 'task name'); if (nameAt < 0) nameAt = 0;
  const groupAt = find('group', 'section');
  const cols = columnsOf(board.id);
  const map = headers.map((h, i) => {
    if (i === nameAt || i === groupAt || !h) return null;
    const c = cols.find((x) => x.title.toLowerCase() === h.toLowerCase());
    if (c) return COMPUTED.has(c.type) ? null : c;
    if (cols.length >= 60) return null;
    const made = core.addColumn(board.id, 'text', h, {}); cols.push(made); return made;
  });
  const users = core.activeUsers(), groups = groupsOf(board.id);
  let n = 0, skipped = 0;
  for (const r of rows) {
    if (!Array.isArray(r)) continue;
    const name = String(r[nameAt] ?? '').trim();
    if (!name) { if (r.some((x) => String(x ?? '').trim())) skipped++; continue; }
    let g = groups[0];
    const gn = groupAt >= 0 ? String(r[groupAt] ?? '').trim().slice(0, 120) : '';
    if (gn) { g = groups.find((x) => x.title.toLowerCase() === gn.toLowerCase()); if (!g) { g = core.addGroup(board.id, gn); groups.push(g); } }
    const vals = {};
    map.forEach((c, i) => { if (!c) return; const v = readCell(c, r[i], users); if (c.dirty) { run('UPDATE columns SET settings=? WHERE id=?', JSON.stringify(c.settings), c.id); c.dirty = false; } try { const x = normalizeValue(c, v, { users: new Set(users.map((u) => u.id)) }); if (x !== null) vals[c.id] = x; } catch { /* a value that doesn't fit is left blank */ } });
    insert('items', { id: newId(), board_id: board.id, group_id: g.id, name: name.slice(0, 500), vals, position: 1e6 + Date.now() / 1e4 + n / 1e4, created_by: user.id, created_at: Date.now(), updated_by: user.id, updated_at: Date.now() });
    n++;
  }
  log(board.id, 'imported', { user, now: `${n} tasks` }); touchBoard(board.id);
  return { added: n, skipped };
});

// ---------- Dashboards ----------
const widgets = (w) => { const s = JSON.stringify(Array.isArray(w) ? w.slice(0, 40) : []); if (s.length > 40000) throw bad('This dashboard is too large.'); return s; };
const team = (ctx) => { if (ctx.user.role === 'guest') throw denied('Guests only see the boards they were invited to.'); };
route('GET', '/dashboards/:id', (ctx) => { team(ctx); const d = one('SELECT * FROM dashboards WHERE id=?', ctx.params.id); if (!d) throw missing('That dashboard'); return { ...d, widgets: JSON.parse(d.widgets) }; });
route('POST', '/dashboards', (ctx) => { maker(ctx); const d = { id: newId(), name: text(ctx.body.name, 80, 'a dashboard name'), widgets: widgets(ctx.body.widgets), created_by: ctx.user.id, created_at: Date.now() }; insert('dashboards', d); touchHome(); return { id: d.id }; });
route('PATCH', '/dashboards/:id', (ctx) => { maker(ctx); const d = one('SELECT * FROM dashboards WHERE id=?', ctx.params.id); if (!d) throw missing('That dashboard'); run('UPDATE dashboards SET name=?, widgets=? WHERE id=?', ctx.body.name === undefined ? d.name : text(ctx.body.name, 80, 'a dashboard name'), ctx.body.widgets === undefined ? d.widgets : widgets(ctx.body.widgets), d.id); touchHome(); });
route('DELETE', '/dashboards/:id', (ctx) => { maker(ctx); const d = one('SELECT * FROM dashboards WHERE id=?', ctx.params.id); if (d && d.created_by !== ctx.user.id && ctx.user.role !== 'admin') throw denied('Only the person who made this dashboard or an admin can delete it.'); run('DELETE FROM dashboards WHERE id=?', ctx.params.id); touchHome(); });

// ---------- My work, inbox, search, trash ----------
const myBoards = (user) => all('SELECT * FROM boards WHERE deleted_at IS NULL').filter((b) => core.access(user, b));
route('GET', '/my-work', ({ user, query }) => {
  const who = query.get('user') || user.id;
  const out = [];
  for (const b of myBoards(user)) {
    const cols = columnsOf(b.id), people = cols.filter((c) => c.type === 'people');
    if (!people.length) continue;
    const status = cols.find((c) => c.type === 'status'), groups = Object.fromEntries(groupsOf(b.id).map((g) => [g.id, g]));
    const items = liveItems(b.id), names = Object.fromEntries(items.map((i) => [i.id, i.name]));
    for (const i of items) if (people.some((c) => i.vals[c.id]?.includes(who))) out.push({ id: i.id, name: i.name, parent: names[i.parent_id], board: b.id, boardName: b.name, group: groups[i.group_id].title, groupColor: groups[i.group_id].color, due: dueDay(i, cols), done: isDone(i, cols), status: status ? { col: status.id, value: i.vals[status.id] ?? null, labels: status.settings.labels } : null, canEdit: core.access(user, b) === 'edit' });
  }
  return out;
});
route('GET', '/notifications', ({ user }) => all('SELECT * FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 100', user.id).filter((n) => !n.board_id || core.canSee(user.id, n.board_id)));
route('POST', '/notifications/read', ({ user, body }) => { if (body.id) run('UPDATE notifications SET read_at=? WHERE id=? AND user_id=? AND read_at IS NULL', Date.now(), Number(body.id), user.id); else run('UPDATE notifications SET read_at=? WHERE user_id=? AND read_at IS NULL', Date.now(), user.id); push({ type: 'home' }, (u) => u === user.id); });
route('GET', '/search', ({ user, query }) => {
  const q = text(query.get('q'), 100);
  if (q.length < 2) return { boards: [], items: [], updates: [] };
  const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`, boards = myBoards(user), ids = new Map(boards.map((b) => [b.id, b.name]));
  const live = 'i.deleted_at IS NULL AND i.archived_at IS NULL AND g.deleted_at IS NULL AND (i.parent_id IS NULL OR EXISTS(SELECT 1 FROM items p WHERE p.id=i.parent_id AND p.deleted_at IS NULL AND p.archived_at IS NULL))';
  const pick = (rows) => rows.filter((r) => ids.has(r.board_id)).slice(0, 25).map((r) => ({ ...r, boardName: ids.get(r.board_id) }));
  return {
    boards: boards.filter((b) => b.name.toLowerCase().includes(q.toLowerCase())).slice(0, 10).map((b) => ({ id: b.id, name: b.name })),
    items: pick(all(`SELECT i.id,i.name,i.board_id FROM items i JOIN groups g ON g.id=i.group_id WHERE i.name LIKE ? ESCAPE '\\' AND ${live} ORDER BY i.updated_at DESC LIMIT 500`, like)),
    updates: pick(all(`SELECT u.id uid,u.body,i.id,i.name,i.board_id FROM updates u JOIN items i ON i.id=u.item_id JOIN groups g ON g.id=i.group_id WHERE u.body LIKE ? ESCAPE '\\' AND ${live} ORDER BY u.created_at DESC LIMIT 200`, like)),
  };
});
route('GET', '/trash', (ctx) => {
  const { user } = ctx;
  if (user.role === 'viewer') return { boards: [], items: [], groups: [] };
  const mine = new Map(myBoards(user).filter((b) => core.access(user, b) === 'edit').map((b) => [b.id, b.name]));
  const named = (rows) => rows.filter((r) => mine.has(r.board_id)).slice(0, 300).map((r) => ({ ...r, boardName: mine.get(r.board_id) }));
  return {
    boards: all('SELECT * FROM boards WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC').filter((b) => core.access(user, b) && core.ownsBoard(user, b)).map((b) => ({ id: b.id, name: b.name, at: b.deleted_at })),
    groups: named(all('SELECT id,title name,board_id,deleted_at at FROM groups WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC')),
    items: named(all('SELECT id,name,board_id,coalesce(deleted_at,archived_at) at,deleted_at IS NULL archived FROM items WHERE deleted_at IS NOT NULL OR archived_at IS NOT NULL ORDER BY at DESC LIMIT 2000')),
  };
});
route('POST', '/trash/:id/restore-board', ({ user, params }) => { const b = one('SELECT * FROM boards WHERE id=?', params.id); if (!b || !core.access(user, b)) throw missing('That board'); if (!core.ownsBoard(user, b)) throw denied(); run('UPDATE boards SET deleted_at=NULL WHERE id=?', b.id); touchHome(); });
route('DELETE', '/trash/:kind/:id', (ctx) => {
  const { user, params } = ctx;
  if (params.kind === 'board') {
    const b = one('SELECT * FROM boards WHERE id=? AND deleted_at IS NOT NULL', params.id);
    if (!b || !core.access(user, b)) throw missing('That board');
    if (!core.ownsBoard(user, b)) throw denied();
    removeFiles(all('SELECT f.id FROM files f JOIN items i ON i.id=f.item_id WHERE i.board_id=?', b.id));
    run('DELETE FROM boards WHERE id=?', b.id);
  } else if (params.kind === 'group') {
    const g = one('SELECT * FROM groups WHERE id=? AND deleted_at IS NOT NULL', params.id);
    if (!g) throw missing('That group');
    boardFor(user, g.board_id, 'own');
    removeFiles(all('SELECT f.id FROM files f JOIN items i ON i.id=f.item_id WHERE i.group_id=?', g.id));
    run('DELETE FROM groups WHERE id=?', g.id);
  } else {
    const i = one('SELECT * FROM items WHERE id=? AND (deleted_at IS NOT NULL OR archived_at IS NOT NULL)', params.id);
    if (!i) throw missing('That task');
    boardFor(user, i.board_id, 'own');
    removeFiles(all('SELECT f.id FROM files f JOIN items i ON i.id=f.item_id WHERE i.id=? OR i.parent_id=?', i.id, i.id));
    run('DELETE FROM items WHERE id=?', i.id);
  }
});
