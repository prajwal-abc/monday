import { h, render, Component, Fragment } from '/vendor/preact.js';
import { useState, useEffect, useRef, useMemo, useLayoutEffect } from '/vendor/hooks.js';
import htm from '/vendor/htm.js';
import { today, addDays, dayDiff, normalizeValue, COMPUTED } from './shared.js';

export { render, Fragment, useState, useEffect, useRef, useMemo, useLayoutEffect };
export const html = htm.bind(h);

/** Skips re-drawing when nothing it was given has changed. Keeps long tables quick. */
export const memo = (fn) => class extends Component {
  shouldComponentUpdate(n) { const p = this.props; for (const k in n) if (n[k] !== p[k]) return true; for (const k in p) if (!(k in n)) return true; return false; }
  render(p) { return h(fn, p); }
};

// ---------- State ----------
export const S = { me: null, ready: false, users: [], usersById: {}, boards: [], workspaces: [], favorites: [], dashboards: [], unread: 0, online: [], board: null, vs: {}, picked: new Set(), open: new Set(), toasts: [], layers: [], tick: 0 };
const subs = new Set();
let queued = false;
export function emit() { if (queued) return; queued = true; queueMicrotask(() => { queued = false; for (const f of subs) f(); }); }
export function useStore() { const [, set] = useState(0); useLayoutEffect(() => { const f = () => set((n) => n + 1); subs.add(f); return () => subs.delete(f); }, []); return S; }

// ---------- Server ----------
export async function api(method, path, body) {
  let res;
  try {
    res = await fetch('/api' + path, { method, headers: { 'X-Worktable': '1', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  } catch { throw new Error("Can't reach the server. Check your connection and try again."); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { if (res.status === 401 && S.me) { S.me = null; loadHome(); } const e = new Error(data.error || 'Something went wrong.'); e.status = res.status; throw e; }
  if (method !== 'GET') checkSoon();
  return data;
}
let busy = 0, stale = false;
/** Shows a change at once, saves it, and puts things right if saving fails. */
export async function save(method, path, body, optimistic) {
  busy++;
  if (optimistic) { optimistic(); emit(); }
  try { return await api(method, path, body); } catch (e) { toast(e.message, { error: true }); stale = true; return null; } finally { busy--; if (!busy && stale) { stale = false; loadBoard(); } }
}
export async function loadHome() {
  try {
    const d = await api('GET', '/boot');
    Object.assign(S, d, { ready: true, usersById: Object.fromEntries((d.users || []).map((u) => [u.id, u])) });
    if (d.me) { listen(); applyTheme(d.me.prefs.theme); }
    document.title = d.app.name;
  } catch (e) { S.ready = true; S.fatal = e.message; }
  emit();
}
export const applyTheme = (t = 'auto') => { if (t === 'auto') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t; };

export function shape(d, prev) {
  const old = prev?.board.id === d.board.id ? prev.byId : {};
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const keep = (key) => { if (prev && same(prev[key], d[key])) d[key] = prev[key]; };
  ['columns', 'groups', 'views', 'members', 'files', 'automations'].forEach(keep);
  d.items = d.items.map((i) => (old[i.id] && same(old[i.id], i) ? old[i.id] : i));
  return index(d);
}
export function index(d) {
  d.byId = Object.fromEntries(d.items.map((i) => [i.id, i]));
  d.subs = {};
  for (const i of d.items) if (i.parent_id) (d.subs[i.parent_id] ||= []).push(i);
  d.filesBy = {};
  for (const f of d.files) (d.filesBy[f.item_id] ||= []).push(f);
  return d;
}
let seq = 0;
export async function loadBoard(id = S.board?.board.id) {
  if (!id) return;
  if (busy) { stale = true; return; }
  const mine = ++seq;
  try {
    const d = await api('GET', `/boards/${id}`);
    if (mine !== seq || S.route?.[0] !== 'board' || S.route[1] !== id) return;
    if (busy) { stale = true; return; }
    S.board = shape(d, S.board); S.boardError = null;
  } catch (e) { if (mine !== seq) return; if (S.board?.board.id !== id || e.status === 404) { S.board = null; S.boardError = e.message; } }
  emit();
}
// Asks the server what changed: every 5 seconds while someone is working, every 20 when they pause, and not at all in a hidden tab.
let listening = false, checkTimer, checking = false, again = false, since = 0, checkedAt = 0, activeAt = Date.now();
const checkIn = (ms) => { clearTimeout(checkTimer); if (listening) checkTimer = setTimeout(check, ms); };
const checkSoon = () => { if (checking) again = true; else checkIn(60); };
async function check() {
  if (checking || document.hidden) return;
  checking = true; again = false;
  try {
    const d = await api('GET', `/changes?since=${since}`);
    // The server keeps two days of changes, so after a long sleep everything is loaded afresh.
    const old = Date.now() - checkedAt > 864e5;
    checkedAt = Date.now();
    since = Math.max(since, d.cursor ?? 0);
    if (old || d.home || d.boards.length) {
      S.tick++;
      if (old || d.home) await loadHome();
      if (old || d.boards.includes(S.board?.board.id)) await loadBoard(); else emit();
    }
  } catch (e) { if (e.status === 401) stopListening(); /* otherwise offline for a moment: the next check tries again */ }
  checking = false;
  checkIn(again ? 60 : Date.now() - activeAt < 120000 ? 5000 : 20000);
}
function listen() {
  if (listening) return;
  listening = true; since = S.cursor; checkedAt = Date.now();
  checkIn(5000);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkSoon(); });
for (const type of ['pointerdown', 'keydown']) addEventListener(type, () => { const idle = Date.now() - activeAt > 120000; activeAt = Date.now(); if (idle) checkSoon(); }, { passive: true, capture: true });
export const stopListening = () => { listening = false; clearTimeout(checkTimer); };

// ---------- Changing tasks ----------
export function patchItem(id, change) {
  const b = S.board; if (!b?.byId[id]) return;
  b.items = b.items.map((i) => (i.id === id ? { ...i, ...change } : i)); index(b);
}
export function setVal(item, col, raw) {
  let v;
  try { v = COMPUTED.has(col.type) ? null : normalizeValue(col, raw); } catch (e) { toast(e.message, { error: true }); return; }
  if (JSON.stringify(v) === JSON.stringify(item.vals[col.id] ?? null)) return;
  const vals = { ...item.vals }; if (v === null) delete vals[col.id]; else vals[col.id] = v;
  return save('PATCH', `/items/${item.id}`, { vals: { [col.id]: v } }, () => patchItem(item.id, { vals }));
}
export const ctxOf = (item, b = S.board) => ({ users: S.usersById, items: b.byId, columns: b.columns, subitems: b.subs[item.id] || [], files: b.filesBy[item.id] || [], subsOf: (id) => b.subs[id] || [] });
export async function bulk(ids, body, msg) {
  const r = await save('POST', '/items/bulk', { ids, ...body });
  if (!r) return;
  const undo = body.action === 'delete' || body.action === 'archive' ? () => save('POST', '/items/restore', { ids }) : null;
  if (msg) toast(msg, { undo });
}
const PIECE = 4e6; // the host accepts at most 4.5 MB per request
export async function upload(itemId, colId, files) {
  for (const f of files) {
    const t = toast(`Uploading ${f.name}…`, { sticky: true });
    try {
      let id = '';
      for (let at = 0; at === 0 || at < f.size; at += PIECE) {
        const r = await fetch(`/api/items/${itemId}/files?name=${encodeURIComponent(f.name)}${colId ? `&col=${colId}` : ''}${id && `&upload=${id}`}${at + PIECE < f.size ? '&more' : ''}`, { method: 'POST', headers: { 'X-Worktable': '1', 'Content-Type': f.type || 'application/octet-stream' }, body: f.slice(at, at + PIECE) });
        const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || 'Something went wrong.');
        id = d.upload;
      }
      checkSoon();
      drop(t); toast(`${f.name} uploaded`);
    } catch (e) { drop(t); toast(`${f.name} wasn't uploaded. ${e.message}`, { error: true }); }
  }
}

// ---------- Addresses ----------
export const parse = () => location.pathname.split('/').filter(Boolean);
export function go(to, { replace } = {}) { if (to !== location.pathname + location.search) history[replace ? 'replaceState' : 'pushState'](null, '', to); S.route = parse(); S.layers = []; S.nav = false; emit(); }
addEventListener('popstate', () => { S.route = parse(); S.layers = []; emit(); });
S.route = parse();
export const Link = ({ to, children, ...p }) => html`<a href=${to} ...${p} onClick=${(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return; e.preventDefault(); p.onClick?.(e); go(to); }}>${children}</a>`;

// ---------- Messages, menus and dialogs ----------
let n = 0;
export const drop = (id) => { S.toasts = S.toasts.filter((t) => t.id !== id); emit(); };
export function toast(text, { error, undo, sticky } = {}) { const id = ++n; S.toasts = [...S.toasts.slice(-3), { id, text, error, undo }]; emit(); if (!sticky) setTimeout(() => drop(id), undo || error ? 8000 : 3500); return id; }
export function closeLayer(id) { const l = S.layers.find((x) => x.id === id); if (!l) return; S.layers = S.layers.filter((x) => x.id !== id); l.onClose?.(); emit(); if (l.back?.isConnected) l.back.focus({ preventScroll: true }); }
const layer = (l) => { const id = ++n; S.layers = [...S.layers, { id, back: document.activeElement, ...l }]; emit(); return id; };
/** A small panel attached to a button. draw(close) is called again whenever data changes. */
export function pop(e, draw, opts = {}) { const el = e.currentTarget || e; const r = el.getBoundingClientRect(); return layer({ kind: 'pop', rect: { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width }, draw, ...opts }); }
export const modal = (title, draw, opts = {}) => layer({ kind: 'modal', title, draw, ...opts });
export const confirmBox = (title, body, action = 'Delete') => new Promise((ok) => {
  let yes = false;
  modal(title, (close) => html`<p class="muted">${body}</p><div class="actions"><button class="btn" onClick=${close}>Cancel</button><button class="btn danger" onClick=${() => { yes = true; close(); }}>${action}</button></div>`, { small: true, onClose: () => ok(yes) });
});
export const ask = (title, labelText, value = '', action = 'Save') => new Promise((ok) => {
  let out = null;
  modal(title, (close) => html`<form onSubmit=${(e) => { e.preventDefault(); const v = e.target.v.value.trim(); if (v) { out = v; close(); } }}><label class="field"><span>${labelText}</span><input name="v" maxlength="120" defaultValue=${value} required /></label><div class="actions"><button type="button" class="btn" onClick=${close}>Cancel</button><button class="btn primary">${action}</button></div></form>`, { small: true, onClose: () => ok(out) });
});

function Pop({ l, top }) {
  const ref = useRef();
  useLayoutEffect(() => {
    const el = ref.current, r = l.rect, w = el.offsetWidth, ht = el.offsetHeight, m = 8;
    let x = l.align === 'end' ? r.right - w : r.left; x = Math.max(m, Math.min(x, innerWidth - w - m));
    let y = r.bottom + 4; if (y + ht > innerHeight - m) y = r.top - ht - 4 >= m ? r.top - ht - 4 : Math.max(m, innerHeight - ht - m);
    el.style.left = x + 'px'; el.style.top = y + 'px';
  });
  useEffect(() => { const el = ref.current; (el.querySelector('[autofocus],input:not([type=checkbox]),textarea') || el.querySelector('button,select') || el).focus({ preventScroll: true }); }, []);
  return html`<div class="shade clear" onPointerDown=${(e) => e.target === e.currentTarget && closeLayer(l.id)}><div class="pop ${l.cls || ''}" role="dialog" aria-label=${l.label || 'Menu'} tabindex="-1" ref=${ref} style=${{ minWidth: Math.max(l.width || 200, l.fit ? l.rect.width : 0) + 'px' }} onKeyDown=${trap}>${l.draw(() => closeLayer(l.id))}</div></div>`;
}
const trap = (e) => {
  const list = [...e.currentTarget.querySelectorAll('button:not(:disabled),input,select,textarea,a[href],[tabindex="0"]')].filter((x) => x.offsetParent);
  if (!list.length) return;
  const i = list.indexOf(document.activeElement);
  if (e.key === 'Tab') { if (e.shiftKey && i <= 0) { e.preventDefault(); list.at(-1).focus(); } else if (!e.shiftKey && i === list.length - 1) { e.preventDefault(); list[0].focus(); } }
  if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && document.activeElement.matches('button.opt')) { e.preventDefault(); list[(i + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length].focus(); }
};
function Modal({ l }) {
  const ref = useRef();
  useEffect(() => { const el = ref.current; (el.querySelector('.modal-body input:not([type=checkbox]):not([type=radio]),.modal-body textarea') || el.querySelector('.modal-body button, .modal-body select') || el).focus(); }, []);
  return html`<div class="shade" onPointerDown=${(e) => e.target === e.currentTarget && closeLayer(l.id)}><div class="modal ${l.small ? 'small' : ''} ${l.wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-label=${l.title} tabindex="-1" ref=${ref} onKeyDown=${trap}><header><h2>${l.title}</h2><button class="icon-btn" aria-label="Close" onClick=${() => closeLayer(l.id)}><${Icon} n="x" /></button></header><div class="modal-body">${l.draw(() => closeLayer(l.id))}</div></div></div>`;
}
export function Layers() {
  useStore();
  return html`${S.layers.map((l) => (l.kind === 'pop' ? html`<${Pop} key=${l.id} l=${l} />` : html`<${Modal} key=${l.id} l=${l} />`))}
  <div class="toasts" role="status" aria-live="polite">${S.toasts.map((t) => html`<div key=${t.id} class="toast ${t.error ? 'error' : ''}"><span>${t.text}</span>${t.undo && html`<button onClick=${() => { t.undo(); drop(t.id); }}>Undo</button>`}<button aria-label="Dismiss" onClick=${() => drop(t.id)}><${Icon} n="x" s=${14} /></button></div>`)}</div>`;
}
addEventListener('keydown', (e) => { if (e.key === 'Escape' && S.layers.length) { e.preventDefault(); e.stopImmediatePropagation(); closeLayer(S.layers.at(-1).id); } }, true);

// ---------- Small pieces ----------
const P = {
  x: 'M4 4l8 8M12 4l-8 8', plus: 'M8 3v10M3 8h10', down: 'M4 6l4 4 4-4', right: 'M6 4l4 4-4 4', left: 'M10 4L6 8l4 4', check: 'M3 8.5l3.2 3.2L13 5', more: 'M3.5 8h.01M8 8h.01M12.5 8h.01',
  search: 'M7 12A5 5 0 107 2a5 5 0 000 10zM10.7 10.7L14 14', bell: 'M4 11V7a4 4 0 018 0v4l1 1H3zM7 14h2', home: 'M2.5 7.5L8 3l5.5 4.5V13h-11z', board: 'M2.5 3h11v10h-11zM2.5 6.5h11M6.5 6.5V13', team: 'M6 7.5a2.3 2.3 0 100-4.6 2.3 2.3 0 000 4.6zM2 13c0-2.2 1.8-3.6 4-3.6s4 1.4 4 3.6M10.5 3.2a2.2 2.2 0 010 4M11.8 9.7c1.4.4 2.2 1.6 2.2 3.3',
  gear: 'M8 10a2 2 0 100-4 2 2 0 000 4zM8 1.8v2M8 12.2v2M1.8 8h2M12.2 8h2M3.6 3.6L5 5M11 11l1.4 1.4M12.4 3.6L11 5M5 11l-1.4 1.4', trash: 'M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.5 9h6l.5-9', star: 'M8 2.2l1.8 3.7 4 .6-2.9 2.8.7 4L8 11.4l-3.6 1.9.7-4L2.200 6.500l4-.6z', chart: 'M3 13V8M8 13V3M13 13V6', filter: 'M2.500 3.500h11L9.500 8.500V13l-3-1.500v-3z', sort: 'M5 3v10M5 13l-2-2M5 13l2-2M11 13V3M11 3L9 5M11 3l2 2', eye: 'M1.500 8S4 3.500 8 3.500 14.500 8 14.500 8 12 12.500 8 12.500 1.500 8 1.500 8zM8 10a2 2 0 100-4 2 2 0 000 4z', chat: 'M2.500 3h11v8H7l-3 2.500V11H2.500z', clip: 'M12.500 7.500l-5 5a2.800 2.800 0 01-4-4l5.500-5.500a1.900 1.900 0 012.700 2.700L6.300 11', lock: 'M4 7.500h8V13H4zM5.500 7.500V5.500a2.500 2.500 0 015 0v2', bolt: 'M9 2L4 9h3.500L7 14l5-7H8.500z', cal: 'M2.500 4h11v9.500h-11zM2.500 7h11M5.500 2.500V5M10.500 2.500V5', grip: 'M6 4h.01M10 4h.01M6 8h.01M10 8h.01M6 12h.01M10 12h.01', play: 'M5 3.500l7 4.500-7 4.500z', stop: 'M4.500 4.500h7v7h-7z', menu: 'M2.500 4.500h11M2.500 8h11M2.500 11.500h11', open: 'M9 3h4v4M13 3L7.500 8.500M11 9.500V13H3V5h3.500', work: 'M3 3h10v10H3zM5.500 8l1.800 1.800L10.700 6', heart: 'M8 13S2.500 9.800 2.500 6.200A2.700 2.700 0 018 5a2.700 2.700 0 015.500 1.200C13.500 9.800 8 13 8 13z', reply: 'M6.500 4L3 7.500 6.500 11M3 7.500h6a4 4 0 014 4V13', link: 'M6.500 5H5a3 3 0 000 6h1.500M9.500 5H11a3 3 0 010 6H9.500M6 8h4',
};
export const Icon = ({ n, s = 16, fill }) => html`<svg width=${s} height=${s} viewBox="0 0 16 16" fill=${fill ? 'currentColor' : 'none'} stroke="currentColor" stroke-width=${n === 'more' || n === 'grip' ? 2 : 1.5} stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d=${P[n]} /></svg>`;
export const initials = (name = '?') => name.split(/\s+/).filter(Boolean).slice(0, 2).map((x) => x[0]).join('').toUpperCase();
export const Avatar = ({ u, s = 26 }) => html`<span class="avatar ${u?.status === 'disabled' ? 'off' : ''}" title=${u?.name || 'Someone'} style=${{ width: s + 'px', height: s + 'px', fontSize: s * 0.4 + 'px', '--c': u?.color || '#7a8a84' }}>${initials(u?.name)}</span>`;
export const People = ({ ids = [], max = 3, s }) => { const l = ids.map((i) => S.usersById[i]).filter(Boolean); return html`<span class="avatars">${l.slice(0, max).map((u) => html`<${Avatar} key=${u.id} u=${u} s=${s} />`)}${l.length > max && html`<span class="more">+${l.length - max}</span>`}</span>`; };
export const Chip = ({ l }) => (l ? html`<span class="chip" style=${{ '--c': l.color }}>${l.done && html`<${Icon} n="check" s=${12} />`}<span>${l.name}</span></span>` : null);
export const Opt = ({ icon, children, on, danger, ...p }) => html`<button type="button" class="opt ${danger ? 'danger' : ''}" aria-pressed=${on === undefined ? undefined : !!on} ...${p}>${icon && html`<${Icon} n=${icon} />`}<span>${children}</span>${on && html`<${Icon} n="check" />`}</button>`;
export const Switch = ({ on, set, label }) => html`<button type="button" class="switch" role="switch" aria-checked=${!!on} aria-label=${label} onClick=${() => set(!on)}><i /></button>`;
export const Empty = ({ title, children }) => html`<div class="empty"><h3>${title}</h3>${children}</div>`;

const D = (s) => new Date(s + 'T12:00:00');
export const fmtDay = (d) => { const x = D(d), y = x.getFullYear() !== new Date().getFullYear(); return x.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(y ? { year: 'numeric' } : {}) }); };
export const fmtDue = (d) => { const k = dayDiff(today(), d); return k === 0 ? 'Today' : k === 1 ? 'Tomorrow' : k === -1 ? 'Yesterday' : fmtDay(d); };
export const ago = (t) => { const s = (Date.now() - t) / 1000; return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : s < 604800 ? `${Math.floor(s / 86400)} d ago` : new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }); };
export const fmtSize = (b) => (b < 1024 ? b + ' B' : b < 1048576 ? Math.round(b / 1024) + ' KB' : (b / 1048576).toFixed(1) + ' MB');
export const plural = (k, w, many = w + 's') => `${k.toLocaleString()} ${k === 1 ? w : many}`;
export const copy = async (t) => { try { await navigator.clipboard.writeText(t); toast('Copied'); } catch { toast('Copying was blocked. Select the text and copy it.', { error: true }); } };
export const monthStart = (d) => d.slice(0, 8) + '01';
export const weekStart = (d) => addDays(d, -((D(d).getDay() + 6) % 7));
export { D as asDate };
