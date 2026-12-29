// Board rules: who can see what, and every change to a task. Automations run from here too.
import { one, all, run, insert, newId } from './db.js';
import { push } from './live.js';
import { sendLater, baseUrl, appName } from './mail.js';
import { normalizeValue, displayValue, isDone, dueDay, today, addDays, isDay, COLORS, COLUMN_TYPES, COMPUTED, TRIGGERS, ACTIONS } from '../public/js/shared.js';

export class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
export const bad = (msg) => new HttpError(400, msg);
export const denied = (msg = "You don't have permission to do that.") => new HttpError(403, msg);
export const missing = (what = 'That') => new HttpError(404, `${what} wasn't found. It may have been deleted, or you may not have access.`);
export const text = (v, max, what) => {
  const s = typeof v === 'string' ? v.trim().slice(0, max) : '';
  if (!s && what) throw bad(`Enter ${what}.`);
  return s;
};

// ---------- People and access ----------
export const activeUsers = () => all("SELECT * FROM users WHERE status='active'");
export const getUser = (id) => (id ? one('SELECT * FROM users WHERE id=?', id) : null);
export const usersById = () => Object.fromEntries(all('SELECT id,name FROM users').map((u) => [u.id, u]));

/** 'edit', 'view' or null. */
export function access(user, board) {
  if (!user || user.status !== 'active' || !board) return null;
  const m = one('SELECT role FROM board_members WHERE board_id=? AND user_id=?', board.id, user.id);
  if (!m && (user.role === 'guest' || board.privacy === 'private')) return null;
  if (user.role === 'viewer' || m?.role === 'viewer') return 'view';
  return 'edit';
}
export function boardFor(user, id, need = 'view') {
  const board = one('SELECT * FROM boards WHERE id=? AND deleted_at IS NULL', id ?? '');
  const a = access(user, board);
  if (!a) throw missing('That board');
  if (need !== 'view' && a !== 'edit') throw denied('You have view-only access to this board.');
  if (need === 'own' && !ownsBoard(user, board)) throw denied('Only the board owner or an admin can do that.');
  return board;
}
export function ownsBoard(user, board) {
  return user.role === 'admin' || board.created_by === user.id || one('SELECT role FROM board_members WHERE board_id=? AND user_id=?', board.id, user.id)?.role === 'owner';
}
export const canSee = (userId, boardId) => !!access(getUser(userId), one('SELECT * FROM boards WHERE id=? AND deleted_at IS NULL', boardId));
export const touchBoard = (id) => push({ type: 'board', id }, (u) => canSee(u, id));
export const touchHome = () => push({ type: 'home' });

const parseItem = (r) => ({ ...r, vals: JSON.parse(r.vals) });
export const columnsOf = (boardId) => all('SELECT * FROM columns WHERE board_id=? AND deleted_at IS NULL ORDER BY position', boardId).map((c) => ({ ...c, settings: JSON.parse(c.settings) }));
export const groupsOf = (boardId) => all('SELECT * FROM groups WHERE board_id=? AND deleted_at IS NULL ORDER BY position', boardId);
export const liveItems = (boardId) => {
  const rows = all('SELECT i.* FROM items i JOIN groups g ON g.id=i.group_id WHERE i.board_id=? AND i.deleted_at IS NULL AND i.archived_at IS NULL AND g.deleted_at IS NULL ORDER BY i.position', boardId).map(parseItem);
  const ids = new Set(rows.map((r) => r.id));
  return rows.filter((r) => !r.parent_id || ids.has(r.parent_id));
};
export function itemFor(user, id, need = 'view') {
  const it = one('SELECT * FROM items WHERE id=? AND deleted_at IS NULL', id ?? '');
  if (!it) throw missing('That task');
  boardFor(user, it.board_id, need);
  return parseItem(it);
}
export const columnIn = (boardId, id) => {
  const c = columnsOf(boardId).find((x) => x.id === id);
  if (!c) throw missing('That column');
  return c;
};
export const groupIn = (boardId, id) => {
  const g = one('SELECT * FROM groups WHERE id=? AND board_id=? AND deleted_at IS NULL', id ?? '', boardId);
  if (!g) throw missing('That group');
  return g;
};

// ---------- Activity and notifications ----------
export function log(boardId, kind, { item, user, auto, field, old, now } = {}) {
  insert('activity', { board_id: boardId, item_id: item?.id, item_name: item?.name, user_id: user?.id, auto: !!auto, kind, field, old: old?.slice(0, 500), new: now?.slice(0, 500), created_at: Date.now() });
}
const EMAIL_PREF = { assigned: 'emailAssigned', mention: 'emailMentions', reply: 'emailMentions', due: 'emailDue' };
export function notify(userId, { kind, text: msg, boardId, itemId, actorId, email }) {
  const user = getUser(userId);
  if (!user || user.status !== 'active' || (userId === actorId && kind !== 'automation')) return;
  if (boardId && !canSee(userId, boardId)) return;
  insert('notifications', { user_id: userId, kind, text: msg, board_id: boardId, item_id: itemId, actor_id: actorId, created_at: Date.now() });
  push({ type: 'notification' }, (u) => u === userId);
  const pref = EMAIL_PREF[kind];
  const wants = email === undefined ? pref && JSON.parse(user.prefs)[pref] !== false : email;
  if (wants) sendLater({ to: user.email, subject: msg.slice(0, 150), lines: [`Hi ${user.name.split(' ')[0]},`, msg], button: { text: `Open in ${appName()}`, url: `${baseUrl()}/board/${boardId}${itemId ? `/item/${itemId}` : ''}` } });
}

// ---------- Tasks ----------
const MAX_ITEMS = 20000;
export function createItem(boardId, { name, groupId, parentId, vals = {}, top }, user, { auto = false, depth = 0, quiet = false } = {}) {
  if (one('SELECT count(*) n FROM items WHERE board_id=?', boardId).n >= MAX_ITEMS) throw bad('This board has reached its limit of 20,000 tasks. Start a new board.');
  const parent = parentId ? one('SELECT * FROM items WHERE id=? AND board_id=? AND deleted_at IS NULL', parentId, boardId) : null;
  if (parentId && !parent) throw missing('That task');
  if (parent?.parent_id) throw bad("Subtasks can't have their own subtasks.");
  const group = parent ? { id: parent.group_id } : groupIn(boardId, groupId || groupsOf(boardId)[0]?.id);
  const edge = one(`SELECT ${top ? 'min' : 'max'}(position) p FROM items WHERE board_id=?`, boardId).p ?? 0;
  const now = Date.now();
  const item = { id: newId(), board_id: boardId, group_id: group.id, parent_id: parent?.id ?? null, name: text(name, 500, 'a name'), vals: {}, position: edge + (top ? -1 : 1), created_by: user?.id ?? null, created_at: now, updated_by: user?.id ?? null, updated_at: now };
  insert('items', item);
  log(boardId, 'created', { item, user, auto });
  for (const col of columnsOf(boardId)) if (vals[col.id] !== undefined && !COMPUTED.has(col.type)) setValue(item, col, vals[col.id], user, { auto, depth, quiet: true });
  if (!quiet && !parent) fire(boardId, { type: 'item_created' }, item, user, depth);
  touchBoard(boardId);
  return item;
}

export function setValue(item, col, raw, user, { auto = false, depth = 0, quiet = false } = {}) {
  const users = usersById();
  const itemIds = col.type === 'dependency' ? new Set(all('SELECT id FROM items WHERE board_id=? AND id<>?', item.board_id, item.id).map((r) => r.id)) : null;
  let value;
  try { value = normalizeValue(col, raw, { users: new Set(Object.keys(users)), itemIds }); } catch (e) { throw bad(e.message); }
  const before = item.vals[col.id] ?? null;
  if (JSON.stringify(before) === JSON.stringify(value)) return item;
  const ctx = { users, items: col.type === 'dependency' ? Object.fromEntries(all('SELECT id,name FROM items WHERE board_id=?', item.board_id).map((r) => [r.id, r])) : {} };
  const old = displayValue(col, item, ctx);
  // Read the row again so a change made by an automation a moment ago is not lost.
  const vals = JSON.parse(one('SELECT vals FROM items WHERE id=?', item.id).vals);
  if (value === null) delete vals[col.id]; else vals[col.id] = value;
  item.vals = vals; item.updated_at = Date.now(); item.updated_by = user?.id ?? null;
  run('UPDATE items SET vals=?, updated_at=?, updated_by=? WHERE id=?', JSON.stringify(vals), item.updated_at, item.updated_by, item.id);
  log(item.board_id, 'value', { item, user, auto, field: col.title, old, now: displayValue(col, item, ctx) });
  if (col.type === 'people') {
    const added = (value || []).filter((id) => !(before || []).includes(id));
    const board = one('SELECT name FROM boards WHERE id=?', item.board_id);
    for (const id of added) notify(id, { kind: 'assigned', text: `${user?.name || 'An automation'} assigned you to "${item.name}" on ${board.name}`, boardId: item.board_id, itemId: item.id, actorId: user?.id });
    if (added.length && !quiet) fire(item.board_id, { type: 'person_assigned', col: col.id }, item, user, depth);
  }
  if (!quiet) {
    if (col.type === 'status') fire(item.board_id, { type: 'status_changed', col: col.id, to: value }, item, user, depth);
    fire(item.board_id, { type: 'column_changed', col: col.id }, item, user, depth);
  }
  touchBoard(item.board_id);
  return item;
}

export function renameItem(item, name, user) {
  const next = text(name, 500, 'a name');
  if (next === item.name) return;
  log(item.board_id, 'renamed', { item, user, old: item.name, now: next });
  run('UPDATE items SET name=?, updated_at=?, updated_by=? WHERE id=?', next, Date.now(), user?.id ?? null, item.id);
  item.name = next;
  touchBoard(item.board_id);
}

/** Moves a task to a group, before another task when given, otherwise at the end. */
export function moveItem(item, groupId, beforeId, user, { auto = false, depth = 0 } = {}) {
  if (item.parent_id) {
    const sib = all('SELECT id FROM items WHERE parent_id=? AND id<>? ORDER BY position', item.parent_id, item.id).map((r) => r.id);
    const at = sib.indexOf(beforeId);
    sib.splice(at < 0 ? sib.length : at, 0, item.id);
    sib.forEach((id, i) => run('UPDATE items SET position=? WHERE id=?', i, id));
    return touchBoard(item.board_id);
  }
  const group = groupIn(item.board_id, groupId);
  const ids = all('SELECT id FROM items WHERE group_id=? AND parent_id IS NULL AND id<>? ORDER BY position', group.id, item.id).map((r) => r.id);
  const at = beforeId ? ids.indexOf(beforeId) : -1;
  ids.splice(at < 0 ? ids.length : at, 0, item.id);
  ids.forEach((id, i) => run('UPDATE items SET position=? WHERE id=?', i, id));
  if (item.group_id !== group.id) {
    const from = one('SELECT title FROM groups WHERE id=?', item.group_id);
    run('UPDATE items SET group_id=? WHERE id=? OR parent_id=?', group.id, item.id, item.id);
    item.group_id = group.id;
    log(item.board_id, 'moved', { item, user, auto, old: from?.title, now: group.title });
    fire(item.board_id, { type: 'item_moved', group: group.id }, item, user, depth);
  }
  touchBoard(item.board_id);
}

export function stampItem(item, field, on, user, auto) {
  run(`UPDATE items SET ${field}=? WHERE id=?`, on ? Date.now() : null, item.id);
  log(item.board_id, field === 'deleted_at' ? (on ? 'deleted' : 'restored') : on ? 'archived' : 'unarchived', { item, user, auto });
  touchBoard(item.board_id);
}

export function copyItem(item, user) {
  const copy = (src, parentId, suffix) => {
    const id = newId(), now = Date.now();
    const vals = { ...src.vals };
    for (const c of columnsOf(src.board_id)) if (c.type === 'time') delete vals[c.id];
    insert('items', { id, board_id: src.board_id, group_id: src.group_id, parent_id: parentId, name: src.name + suffix, vals, position: src.position + (parentId ? 0 : 0.5), created_by: user.id, created_at: now, updated_by: user.id, updated_at: now });
    return id;
  };
  const id = copy(item, item.parent_id, ' (copy)');
  for (const s of all('SELECT * FROM items WHERE parent_id=? AND deleted_at IS NULL AND archived_at IS NULL', item.id).map(parseItem)) copy(s, id, '');
  log(item.board_id, 'created', { item: { id, name: item.name + ' (copy)' }, user });
  touchBoard(item.board_id);
  return id;
}

// ---------- Automations ----------
const MAX_DEPTH = 5;
export function checkAutomation(boardId, body) {
  const cols = columnsOf(boardId);
  const col = (id, types) => {
    const c = cols.find((x) => x.id === id && (!types || types.includes(x.type)));
    if (!c) throw bad('Choose a column for each step of the automation.');
    return c;
  };
  const lbl = (c, id, any) => { if (any && !id) return null; if (!c.settings.labels.some((l) => l.id === id)) throw bad(`Choose a label from ${c.title}.`); return id; };
  const t = body.trigger || {};
  if (!Object.hasOwn(TRIGGERS, t.type)) throw bad('Choose what starts the automation.');
  const trigger = { type: t.type };
  if (t.type === 'status_changed') { const c = col(t.col, ['status']); trigger.col = c.id; trigger.to = lbl(c, t.to, true); }
  if (t.type === 'person_assigned') trigger.col = col(t.col, ['people']).id;
  if (t.type === 'column_changed') trigger.col = col(t.col).id;
  if (t.type === 'item_moved') trigger.group = groupIn(boardId, t.group).id;
  if (t.type === 'date_arrives') { trigger.col = col(t.col, ['date', 'timeline']).id; trigger.offset = Math.max(-60, Math.min(60, Math.round(Number(t.offset) || 0))); }
  let condition = null;
  if (body.condition?.col) { const c = col(body.condition.col, ['status']); condition = { col: c.id, is: lbl(c, body.condition.is) }; }
  const list = Array.isArray(body.actions) ? body.actions.slice(0, 5) : [];
  if (!list.length) throw bad('Add at least one action.');
  const actions = list.map((a) => {
    if (!Object.hasOwn(ACTIONS, a.type)) throw bad('Choose an action.');
    const o = { type: a.type };
    if (a.type === 'notify') { o.who = ['assignees', 'creator'].includes(a.who) || getUser(a.who) ? a.who : 'assignees'; o.message = text(a.message, 500); o.email = !!a.email; }
    if (a.type === 'set_status') { const c = col(a.col, ['status']); o.col = c.id; o.label = lbl(c, a.label); }
    if (a.type === 'move_group') o.group = groupIn(boardId, a.group).id;
    if (a.type === 'assign') { o.col = col(a.col, ['people']).id; if (a.user !== 'actor' && !getUser(a.user)) throw bad('Choose who to assign.'); o.user = a.user; }
    if (a.type === 'set_date') { o.col = col(a.col, ['date']).id; o.days = Math.max(-365, Math.min(365, Math.round(Number(a.days) || 0))); }
    if (a.type === 'create_subitem') o.name = text(a.name, 500, 'a name for the subtask');
    if (a.type === 'create_item') { o.name = text(a.name, 500, 'a name for the new task'); o.group = groupIn(boardId, a.group).id; }
    return o;
  });
  return { trigger, condition, actions };
}

export function fire(boardId, event, item, user, depth = 0) {
  if (depth >= MAX_DEPTH) return;
  for (const a of all('SELECT * FROM automations WHERE board_id=? AND enabled=1 ORDER BY created_at', boardId)) {
    const t = JSON.parse(a.trigger);
    if (t.type !== event.type || (t.col && t.col !== event.col) || (t.group && t.group !== event.group) || (t.type === 'status_changed' && t.to && t.to !== event.to)) continue;
    execute(a, item, user, depth);
  }
}
export function execute(a, item, user, depth) {
  const fresh = one('SELECT * FROM items WHERE id=? AND deleted_at IS NULL AND archived_at IS NULL', item.id);
  if (!fresh) return;
  const it = parseItem(fresh);
  const cond = a.condition && JSON.parse(a.condition);
  if (cond && it.vals[cond.col] !== cond.is) return;
  const cols = columnsOf(a.board_id);
  const opts = { auto: true, depth: depth + 1 };
  for (const x of JSON.parse(a.actions)) {
    try {
      const col = x.col && cols.find((c) => c.id === x.col);
      if (x.col && !col) continue;
      if (x.type === 'set_status') setValue(it, col, x.label, user, opts);
      else if (x.type === 'assign') { const id = x.user === 'actor' ? user?.id : x.user; if (id) setValue(it, col, [...(it.vals[col.id] || []), id], user, opts); }
      else if (x.type === 'set_date') setValue(it, col, addDays(today(), x.days), user, opts);
      else if (x.type === 'move_group') { if (!it.parent_id && it.group_id !== x.group) moveItem(it, x.group, null, user, opts); }
      else if (x.type === 'archive') stampItem(it, 'archived_at', true, user, true);
      else if (x.type === 'create_subitem') { if (!it.parent_id) createItem(a.board_id, { name: x.name, parentId: it.id }, user, opts); }
      else if (x.type === 'create_item') createItem(a.board_id, { name: x.name, groupId: x.group }, user, opts);
      else if (x.type === 'notify') {
        const who = x.who === 'creator' ? [it.created_by] : x.who === 'assignees' ? cols.filter((c) => c.type === 'people').flatMap((c) => it.vals[c.id] || []) : [x.who];
        for (const id of new Set(who.filter(Boolean))) notify(id, { kind: 'automation', text: x.message ? `${x.message} ("${it.name}")` : `"${it.name}" was updated`, boardId: a.board_id, itemId: it.id, actorId: user?.id, email: x.email });
      }
    } catch (e) { if (!(e instanceof HttpError)) throw e; } // a deleted group or full board stops this step only
    Object.assign(it, parseItem(one('SELECT * FROM items WHERE id=?', it.id)));
  }
  run('UPDATE automations SET runs=runs+1, last_run=? WHERE id=?', Date.now(), a.id);
}

const once = (key) => run('INSERT OR IGNORE INTO fired(key,at) VALUES(?,?)', key, Date.now()).changes === 1;
/** Runs every few minutes: date automations, and reminders for work due today or tomorrow. */
export function dailyChecks() {
  const now = today();
  for (const a of all("SELECT a.* FROM automations a JOIN boards b ON b.id=a.board_id WHERE a.enabled=1 AND b.deleted_at IS NULL AND a.trigger LIKE '%date_arrives%'")) {
    const t = JSON.parse(a.trigger);
    if (t.type !== 'date_arrives') continue;
    for (const it of liveItems(a.board_id)) {
      const v = it.vals[t.col];
      const day = v?.to ?? v;
      if (isDay(day) && addDays(day, t.offset) === now && once(`${a.id}:${it.id}:${day}`)) execute(a, it, null, 0);
    }
  }
  for (const b of all('SELECT * FROM boards WHERE deleted_at IS NULL')) {
    const cols = columnsOf(b.id), people = cols.filter((c) => c.type === 'people');
    if (!people.length) continue;
    for (const it of liveItems(b.id)) {
      const day = dueDay(it, cols);
      if (!day || (day !== now && day !== addDays(now, 1)) || isDone(it, cols)) continue;
      for (const uid of new Set(people.flatMap((c) => it.vals[c.id] || []))) {
        if (once(`due:${it.id}:${uid}:${day}:${day === now ? 0 : 1}`)) notify(uid, { kind: 'due', text: `"${it.name}" is due ${day === now ? 'today' : 'tomorrow'} (${b.name})`, boardId: b.id, itemId: it.id });
      }
    }
  }
  run('DELETE FROM fired WHERE at<?', Date.now() - 400 * 864e5);
}

// ---------- Building boards ----------
export function addColumn(boardId, type, title, settings, position) {
  const pos = position ?? (one('SELECT max(position) p FROM columns WHERE board_id=?', boardId).p ?? 0) + 1;
  const c = { id: newId(), board_id: boardId, type, title, settings, width: COLUMN_TYPES[type].width, position: pos };
  insert('columns', c);
  return c;
}
export function addGroup(boardId, title, color, top) {
  const p = one('SELECT min(position) a, max(position) b, count(*) n FROM groups WHERE board_id=?', boardId);
  const g = { id: newId(), board_id: boardId, title, color: color || COLORS[[3, 0, 5, 4, 6, 7][p.n % 6]], position: top ? (p.a ?? 0) - 1 : (p.b ?? 0) + 1 };
  insert('groups', g);
  return g;
}
export function buildBoard({ workspaceId, name, privacy, template }, user, withSamples) {
  const t = template.make();
  const id = newId();
  insert('boards', { id, workspace_id: workspaceId, name, description: '', privacy, created_by: user.id, created_at: Date.now() });
  insert('board_members', { board_id: id, user_id: user.id, role: 'owner' });
  const cols = Object.fromEntries(Object.entries(t.columns).map(([k, [type, title, settings]]) => [k, addColumn(id, type, title, settings || {})]));
  const groups = t.groups.map((g) => addGroup(id, g));
  const view = (nm, type, cfg = {}, extra = {}) => insert('views', { id: newId(), board_id: id, name: nm, type, config: cfg, position: one('SELECT count(*) n FROM views WHERE board_id=?', id).n, ...extra });
  view('Table', 'table'); view('Kanban', 'kanban');
  if (cols.due || cols.plan) view('Calendar', 'calendar');
  if (cols.plan) view('Timeline', 'timeline');
  if (t.automation === 'done') {
    const c = cols.status, done = c.settings.labels.find((l) => l.done);
    insert('automations', { id: newId(), board_id: id, trigger: { type: 'status_changed', col: c.id, to: done.id }, actions: [{ type: 'move_group', group: groups.at(-1).id }], created_by: user.id, created_at: Date.now() });
  }
  if (withSamples) for (const [g, nm, v] of t.items) {
    const vals = {};
    for (const [k, x] of Object.entries(v)) {
      const c = cols[k];
      vals[c.id] = c.type === 'status' ? c.settings.labels.find((l) => l.name === x).id : c.type === 'date' ? addDays(today(), x) : c.type === 'timeline' ? { from: addDays(today(), x[0]), to: addDays(today(), x[1]) } : x;
    }
    if (cols.owner) vals[cols.owner.id] = [user.id];
    createItem(id, { name: nm, groupId: groups[g].id, vals }, user, { quiet: true });
  }
  return id;
}
