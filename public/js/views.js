import { html, S, Icon, People, Avatar, Chip, Empty, emit, save, pop, toast, copy, patchItem, setVal, ask, useState, fmtDay, fmtDue, fmtSize, plural, monthStart, weekStart, asDate } from './lib.js';
import { today, addDays, dayDiff, isDone, dueDay, fmtNumber, evalFormula, timeTotal, fmtDuration, COLORS } from './shared.js';
import { openItem, moveTo, setView } from './board.js';

const Pick = ({ label, value, set, options }) => html`<label class="pick"><span>${label}</span><select value=${value} onChange=${(e) => set(e.target.value)}>${options.map(([k, t]) => html`<option value=${k}>${t}</option>`)}</select></label>`;
/** A view's own choice (which column, which chart). Editors save it for everyone; viewers change it for themselves. */
const choose = (view, edit, change) => { if (edit) save('PATCH', `/views/${view.id}`, { config: { ...view.config, ...change } }, () => { view.config = { ...view.config, ...change }; if (S.vs[view.id]) Object.assign(S.vs[view.id], change); }); else setView(view, change); };
const conf = (view, vs) => ({ ...view.config, ...vs });
const cols = (b, ...t) => b.columns.filter((c) => t.includes(c.type));
const statusOf = (b, i) => { const c = b.columns.find((x) => x.type === 'status'); return c && c.settings.labels.find((l) => l.id === i.vals[c.id]); };

// ---------- Kanban ----------
let held = null;
export function Kanban({ b, view, vs, items, edit }) {
  const list = cols(b, 'status'), by = conf(view, vs).by || list[0]?.id || 'group', col = list.find((c) => c.id === by);
  const lanes = col ? [...col.settings.labels.map((l) => ({ id: l.id, name: l.name, color: l.color })), { id: null, name: 'No label', color: '#9AA5A0' }] : b.groups.map((g) => ({ id: g.id, name: g.title, color: g.color }));
  const at = (i) => (col ? i.vals[col.id] ?? null : i.group_id), people = cols(b, 'people');
  return html`<div class="sub-tools"><${Pick} label="Lanes by" value=${col ? col.id : 'group'} set=${(v) => choose(view, edit, { by: v })} options=${[...list.map((c) => [c.id, c.title]), ['group', 'Group']]} /></div>
    <div class="kanban">${lanes.map((l) => { const mine = items.filter((i) => at(i) === l.id); if (l.id === null && !mine.length) return null; return html`<${Lane} key=${l.id} l=${l} n=${mine.length} edit=${edit} drop=${(id) => { const it = b.byId[id]; if (!it || at(it) === l.id) return; col ? setVal(it, col, l.id) : moveTo(id, l.id, null); }} add=${(name) => save('POST', `/boards/${b.board.id}/items`, { name, group: col ? b.groups[0].id : l.id, vals: col && l.id ? { [col.id]: l.id } : {} })}>
      ${mine.map((i) => { const due = dueDay(i, b.columns), who = people.flatMap((c) => i.vals[c.id] || []); return html`<article class="card" key=${i.id} draggable=${edit} onDragStart=${(e) => { held = i.id; e.dataTransfer.setData('text/plain', i.name); }} onDragEnd=${() => { held = null; }}><button class="title" onClick=${() => openItem(i.id)}>${i.name}</button><div class="row wrap">${cols(b, 'status').filter((c) => c.id !== col?.id).map((c) => html`<${Chip} key=${c.id} l=${c.settings.labels.find((x) => x.id === i.vals[c.id])} />`)}</div><footer>${due && html`<span class=${due < today() && !isDone(i, b.columns) ? 'late' : 'muted'}>${fmtDue(due)}</span>`}${i.updates > 0 && html`<span class="muted row"><${Icon} n="chat" s=${14} />${i.updates}</span>`}${b.subs[i.id] && html`<span class="muted">${b.subs[i.id].filter((s) => isDone(s, b.columns)).length}/${b.subs[i.id].length} subtasks</span>`}<span class="grow"></span><${People} ids=${who} s=${22} /></footer>
        ${edit && html`<select class="card-move" aria-label=${`Move ${i.name}`} value=${l.id ?? ''} onChange=${(e) => (col ? setVal(i, col, e.target.value || null) : moveTo(i.id, e.target.value, null))}>${lanes.map((x) => html`<option value=${x.id ?? ''}>${x.name}</option>`)}</select>`}</article>`; })}<//>`; })}</div>`;
}
function Lane({ l, n, edit, drop, add, children }) {
  const [over, set] = useState(false), [v, setV] = useState('');
  return html`<section class="lane ${over ? 'over' : ''}" style=${{ '--c': l.color }} onDragOver=${(e) => { if (held) { e.preventDefault(); set(true); } }} onDragLeave=${(e) => { if (!e.currentTarget.contains(e.relatedTarget)) set(false); }} onDrop=${(e) => { e.preventDefault(); set(false); if (held) drop(held); held = null; }}><header><i class="dot" /><h3>${l.name}</h3><span class="muted">${n}</span></header><div class="cards">${children}</div>${edit && l.id && html`<form onSubmit=${(e) => { e.preventDefault(); if (v.trim()) { add(v.trim()); setV(''); } }}><input placeholder="Add a task" aria-label=${`Add a task to ${l.name}`} value=${v} onInput=${(e) => setV(e.target.value)} /></form>`}</section>`;
}

// ---------- Calendar ----------
export function Calendar({ b, view, vs, items, edit }) {
  const [m, setM] = useState(monthStart(today()));
  const list = cols(b, 'date', 'timeline'), col = list.find((c) => c.id === conf(view, vs).date) || list[0];
  if (!col) return html`<${Empty} title="No dates to show"><p>Add a Date or Timeline column to this board, and tasks will appear here.</p><//>`;
  const all = [...items, ...items.flatMap((i) => b.subs[i.id] || [])], first = weekStart(m), next = monthStart(addDays(m, 32)), weeks = Math.ceil((dayDiff(first, next)) / 7);
  const on = (i, d) => { const v = i.vals[col.id]; return v && (col.type === 'date' ? v === d : v.from <= d && d <= v.to); };
  const drop = (d) => { const i = b.byId[held]; held = null; if (!i) return; const v = i.vals[col.id]; setVal(i, col, col.type === 'date' ? d : { from: d, to: addDays(d, v ? dayDiff(v.from, v.to) : 0) }); };
  return html`<div class="sub-tools"><button class="icon-btn" aria-label="Previous month" onClick=${() => setM(monthStart(addDays(m, -1)))}><${Icon} n="left" /></button><h2 class="month">${asDate(m).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</h2><button class="icon-btn" aria-label="Next month" onClick=${() => setM(next)}><${Icon} n="right" /></button><button class="btn small" onClick=${() => setM(monthStart(today()))}>Today</button>${list.length > 1 && html`<${Pick} label="Dates from" value=${col.id} set=${(v) => choose(view, edit, { date: v })} options=${list.map((c) => [c.id, c.title])} />`}</div>
    <div class="cal-wrap"><div class="cal"><div class="cal-head">${[0, 1, 2, 3, 4, 5, 6].map((d) => html`<span>${asDate(addDays(first, d)).toLocaleDateString(undefined, { weekday: 'short' })}</span>`)}</div>${Array.from({ length: weeks * 7 }, (_, n) => { const d = addDays(first, n), mine = all.filter((i) => on(i, d)); return html`<div key=${d} class="day ${d < m || d >= next ? 'dim' : ''} ${d === today() ? 'now' : ''}" onDragOver=${(e) => held && e.preventDefault()} onDrop=${(e) => { e.preventDefault(); drop(d); }}><header><span>${Number(d.slice(8))}</span>${edit && html`<button class="icon-btn tiny" aria-label=${`Add a task on ${fmtDay(d)}`} onClick=${async () => { const t = await ask(`New task on ${fmtDay(d)}`, 'Task name', '', 'Add task'); if (t) save('POST', `/boards/${b.board.id}/items`, { name: t, vals: { [col.id]: col.type === 'date' ? d : { from: d, to: d } } }); }}><${Icon} n="plus" s=${13} /></button>`}</header>
      ${mine.slice(0, 4).map((i) => html`<${Pill} key=${i.id} b=${b} i=${i} edit=${edit} />`)}${mine.length > 4 && html`<button class="plain muted" onClick=${(e) => pop(e, () => html`<div class="pad stack">${mine.map((i) => html`<${Pill} b=${b} i=${i} />`)}</div>`)}>${mine.length - 4} more</button>`}</div>`; })}</div></div>`;
}
const Pill = ({ b, i, edit }) => html`<button class="pill ${isDone(i, b.columns) ? 'done' : ''}" style=${{ '--c': statusOf(b, i)?.color || '#7a8a84' }} title=${`${i.name}${statusOf(b, i) ? `, ${statusOf(b, i).name}` : ''}`} draggable=${edit} onDragStart=${(e) => { held = i.id; e.dataTransfer.setData('text/plain', i.name); }} onDragEnd=${() => { held = null; }} onClick=${() => openItem(i.id)}>${i.name}</button>`;

// ---------- Timeline ----------
export function Timeline({ b, view, vs, items, edit }) {
  const list = cols(b, 'timeline', 'date'), cfg = conf(view, vs), col = list.find((c) => c.id === cfg.date) || cols(b, 'timeline')[0] || list[0], zoom = cfg.zoom || 'month';
  const [move, setMove] = useState(null);
  if (!col) return html`<${Empty} title="No schedule to show"><p>Add a Timeline or Date column to this board, and tasks will appear here as bars.</p><//>`;
  const val = (i) => { const v = i.vals[col.id]; return !v ? null : col.type === 'date' ? { from: v, to: v } : v; };
  const w = { week: 44, month: 20, quarter: 8 }[zoom], dated = items.map((i) => val(i)).filter(Boolean);
  const from = weekStart(addDays([...dated.map((v) => v.from), today()].sort()[0], -7)), to = addDays([...dated.map((v) => v.to), addDays(today(), 60)].sort().at(-1), 21), days = Math.min(1100, dayDiff(from, to));
  const x = (d) => dayDiff(from, d) * w;
  const start = (e, i, mode) => {
    if (!edit || e.button) return; e.preventDefault(); e.stopPropagation();
    const x0 = e.clientX, v = val(i); let cur = v, moved = false;
    const mv = (ev) => { const n = Math.round((ev.clientX - x0) / w); if (n) moved = true; cur = mode === 'move' || col.type === 'date' ? { from: addDays(v.from, n), to: addDays(v.to, n) } : mode === 'left' ? { from: addDays(v.from, Math.min(n, dayDiff(v.from, v.to))), to: v.to } : { from: v.from, to: addDays(v.to, Math.max(n, -dayDiff(v.from, v.to))) }; setMove({ id: i.id, v: cur }); };
    const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); setMove(null); if (moved) setVal(i, col, col.type === 'date' ? cur.from : cur); else if (mode === 'move') openItem(i.id); };
    addEventListener('pointermove', mv); addEventListener('pointerup', up);
  };
  const months = []; for (let d = 0; d < days;) { const day = addDays(from, d), end = Math.min(days, dayDiff(from, monthStart(addDays(monthStart(day), 32)))); months.push({ day, d, n: end - d }); d = end; }
  const none = items.filter((i) => !val(i)).length, deps = cols(b, 'dependency'), rows = b.groups.flatMap((g) => { const r = items.filter((i) => i.group_id === g.id && val(i)); return r.length ? [{ g }, ...r.map((i) => ({ i, g }))] : []; }), rowOf = Object.fromEntries(rows.map((r, n) => [r.i?.id, n]));
  const H = 36, arrows = rows.flatMap(({ i }) => (i ? deps.flatMap((c) => i.vals[c.id] || []).filter((id) => rowOf[id] !== undefined).map((id) => { const a = val(b.byId[id]), z = val(i), x1 = x(a.to) + w, y1 = rowOf[id] * H + H / 2, x2 = x(z.from), y2 = rowOf[i.id] * H + H / 2, mid = Math.max(x1 + 8, x2 - 8); return html`<path key=${id + i.id} class=${z.from <= a.to ? 'clash' : ''} d=${`M${x1} ${y1}H${mid}V${y2}H${x2}`} marker-end="url(#tip)"><title>${z.from <= a.to ? `${i.name} starts before ${b.byId[id].name} ends` : `${i.name} follows ${b.byId[id].name}`}</title></path>`; }) : []));
  return html`<div class="sub-tools"><div class="segmented" role="group" aria-label="Zoom">${['week', 'month', 'quarter'].map((z) => html`<button aria-pressed=${z === zoom} onClick=${() => choose(view, edit, { zoom: z })}>${{ week: 'Weeks', month: 'Months', quarter: 'Quarters' }[z]}</button>`)}</div>${list.length > 1 && html`<${Pick} label="Dates from" value=${col.id} set=${(v) => choose(view, edit, { date: v })} options=${list.map((c) => [c.id, c.title])} />`}${none > 0 && html`<span class="muted">${plural(none, 'task')} without dates not shown</span>`}</div>
    ${rows.length ? html`<div class="gantt" ref=${(el) => { if (el && !el.dataset.at) { el.dataset.at = 1; el.scrollLeft = Math.max(0, x(today()) - 160); } }}><div class="gantt-names"><div class="gantt-top"></div>${rows.map((r) => (r.i ? html`<button class="gantt-name" key=${r.i.id} onClick=${() => openItem(r.i.id)}>${r.i.name}</button>` : html`<div class="gantt-group" key=${r.g.id} style=${{ '--g': r.g.color }}>${r.g.title}</div>`))}</div>
      <div class="gantt-days" style=${{ width: days * w + 'px', '--w': w * 7 + 'px' }}><div class="gantt-top">${months.map((k) => html`<span class="gm" style=${{ left: k.d * w + 'px', width: k.n * w + 'px' }}>${k.n * w > 44 && asDate(k.day).toLocaleDateString(undefined, { month: 'short', year: k.day.slice(5, 7) === '01' || !k.d ? 'numeric' : undefined })}</span>`)}${w > 10 && Array.from({ length: Math.ceil(days / 7) }, (_, n) => html`<span class="gw" style=${{ left: n * 7 * w + 'px' }}>${Number(addDays(from, n * 7).slice(8))}</span>`)}</div>
        <div class="gantt-body" style=${{ height: rows.length * H + 'px' }}><i class="gantt-now" title="Today" style=${{ left: x(today()) + w / 2 + 'px' }} />
        ${rows.map(({ i }, n) => { if (!i) return null; const v = move?.id === i.id ? move.v : val(i), l = statusOf(b, i), wide = (dayDiff(v.from, v.to) + 1) * w; return html`<div key=${i.id} class="bar ${wide < i.name.length * 7 + 18 ? 'short-bar' : ''}" style=${{ top: n * H + 5 + 'px', left: x(v.from) + 'px', width: Math.max(wide, 8) + 'px', '--c': l?.color || '#7a8a84' }} title=${`${i.name}: ${fmtDay(v.from)} to ${fmtDay(v.to)}${l ? `, ${l.name}` : ''}`} onPointerDown=${(e) => start(e, i, 'move')}>${edit && col.type === 'timeline' && html`<i class="edge" onPointerDown=${(e) => start(e, i, 'left')} />`}<span>${i.name}</span>${edit && col.type === 'timeline' && html`<i class="edge end" onPointerDown=${(e) => start(e, i, 'right')} />`}</div>`; })}
        <svg class="arrows" width=${days * w} height=${rows.length * H}><defs><marker id="tip" viewBox="0 0 6 6" refX="5" refY="3" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0l6 3-6 3z" /></marker></defs>${arrows}</svg></div></div></div>` : html`<${Empty} title="Nothing scheduled yet"><p>Give tasks a value in ${col.title} and they will appear here.</p><//>`}`;
}

// ---------- Charts (also used by dashboards) ----------
export const chartBy = (b) => [['group', 'Group'], ...cols(b, 'status', 'people', 'tags').map((c) => [c.id, c.title])];
export const chartOf = (b) => [['count', 'Number of tasks'], ...cols(b, 'number', 'formula', 'time').map((c) => [c.id, `Total ${c.title}`])];
/** Adds up tasks for a chart. Tasks with two people or tags count once under each. */
export function tally(b, items, by, of = 'count') {
  const m = b.columns.find((c) => c.id === of), c = b.columns.find((x) => x.id === by);
  const size = (i) => { if (!m) return 1; const v = m.type === 'formula' ? evalFormula(m, i, b.columns) : m.type === 'time' ? timeTotal(i.vals[m.id]) / 3600 : i.vals[m.id]; return typeof v === 'number' ? v : 0; };
  const keys = !c ? b.groups.map((g) => ({ id: g.id, name: g.title, has: (i) => i.group_id === g.id })) : c.type === 'people' ? S.users.map((u) => ({ id: u.id, name: u.name, user: u, has: (i) => i.vals[c.id]?.includes(u.id) })) : c.settings.labels.map((l) => ({ id: l.id, name: l.name, color: l.color, has: (i) => [].concat(i.vals[c.id] ?? []).includes(l.id) }));
  if (c) keys.push({ id: null, name: c.type === 'people' ? 'Unassigned' : 'No label', color: '#9AA5A0', has: (i) => !i.vals[c.id] });
  return { rows: keys.map((k) => ({ ...k, items: items.filter(k.has) })).map((k) => ({ ...k, value: k.items.reduce((a, i) => a + size(i), 0) })).filter((k) => k.value || (k.id !== null && c?.type === 'status')), fmt: (n) => (m?.type === 'time' ? fmtDuration(n * 3600) : fmtNumber(n, m?.settings)) };
}
export function Bars({ b, items, by, of, split }) {
  const { rows, fmt } = tally(b, items, by, of), max = Math.max(1, ...rows.map((r) => r.value)), s = b.columns.find((c) => c.id === split);
  if (!rows.some((r) => r.value)) return html`<p class="muted">Nothing to add up yet.</p>`;
  return html`${s && html`<div class="legend">${s.settings.labels.map((l) => html`<span><i style=${{ background: l.color }} />${l.name}</span>`)}<span><i style=${{ background: '#9AA5A0' }} />No label</span></div>`}<div class="bars" role="table">${rows.map((r) => html`<div class="bar-row" role="row" key=${r.id}><span class="bar-name" role="rowheader">${r.user && html`<${Avatar} u=${r.user} s=${20} />`}<span>${r.name}</span></span><span class="bar-track" aria-hidden="true">${s ? tally(b, r.items, s.id, of).rows.filter((x) => x.value).map((x) => html`<i key=${x.id} title=${`${r.name}, ${x.name}: ${fmt(x.value)}`} style=${{ width: (x.value / max) * 100 + '%', background: x.color }} />`) : html`<i title=${`${r.name}: ${fmt(r.value)}`} style=${{ width: (r.value / max) * 100 + '%', background: r.color || 'var(--brand-bar)' }} />`}</span><b role="cell">${fmt(r.value)}</b></div>`)}</div>`;
}
export function ChartView({ b, view, vs, items, edit }) {
  const cfg = conf(view, vs), st = cols(b, 'status'), by = cfg.by || st[0]?.id || 'group', of = cfg.of || 'count', split = cfg.split || '';
  const set = (k) => (v) => choose(view, edit, { [k]: v });
  return html`<div class="sub-tools"><${Pick} label="Show" value=${of} set=${set('of')} options=${chartOf(b)} /><${Pick} label="by" value=${by} set=${set('by')} options=${chartBy(b)} /><${Pick} label="split by" value=${split} set=${set('split')} options=${[['', 'Nothing'], ...st.filter((c) => c.id !== by).map((c) => [c.id, c.title])]} /></div><div class="chart-card"><${Bars} b=${b} items=${items} by=${by} of=${of} split=${split === by ? '' : split} /></div>`;
}

// ---------- Workload ----------
export function Load({ boards, weeks = 6 }) {
  const w0 = weekStart(today()), ws = Array.from({ length: weeks }, (_, i) => addDays(w0, i * 7)), rows = {};
  for (const { b, items } of boards) for (const i of items) {
    if (isDone(i, b.columns)) continue;
    const tl = cols(b, 'timeline').map((c) => i.vals[c.id]).find(Boolean), due = dueDay(i, b.columns), v = tl || (due && { from: due, to: due });
    for (const u of new Set(cols(b, 'people').flatMap((c) => i.vals[c.id] || []))) { const r = (rows[u] ||= { late: [], none: [], w: ws.map(() => []) }); if (!v) r.none.push(i); else if (v.to < today()) r.late.push(i); else ws.forEach((d, n) => { if (v.from <= addDays(d, 6) && v.to >= d) r.w[n].push(i); }); }
  }
  const ids = Object.keys(rows).filter((u) => S.usersById[u]).sort((a, z) => S.usersById[a].name.localeCompare(S.usersById[z].name)), max = Math.max(1, ...ids.flatMap((u) => rows[u].w.map((x) => x.length)));
  if (!ids.length) return html`<${Empty} title="No open work assigned"><p>Assign tasks to people and give them dates to compare workloads.</p><//>`;
  const cell = (l, late) => html`<td><button class="load ${late && l.length ? 'late' : ''}" disabled=${!l.length} style=${{ '--k': late ? 0 : l.length / max }} aria-label=${plural(l.length, 'task')} onClick=${(e) => pop(e, () => html`<div class="opts">${l.map((i) => html`<a class="opt" href=${`/board/${i.board_id}/item/${i.id}`} onClick=${(ev) => { if (S.board?.board.id === i.board_id && S.route[0] === 'board') { ev.preventDefault(); openItem(i.id); } }}><span>${i.name}</span></a>`)}</div>`)}>${l.length || ''}</button></td>`;
  return html`<div class="load-wrap"><table class="load-table"><thead><tr><th>Person</th><th>Overdue</th>${ws.map((d, i) => html`<th>${i ? `Week of ${fmtDay(d)}` : 'This week'}</th>`)}<th>No date</th></tr></thead><tbody>${ids.map((u) => html`<tr key=${u}><th scope="row"><span class="row"><${Avatar} u=${S.usersById[u]} />${S.usersById[u].name}</span></th>${cell(rows[u].late, true)}${rows[u].w.map((l) => cell(l))}${cell(rows[u].none)}</tr>`)}</tbody></table></div><p class="muted">Open tasks per person. Tasks that run over several weeks count in each one.</p>`;
}
export const Workload = ({ b, items }) => html`<div class="chart-card"><${Load} boards=${[{ b, items: [...items, ...items.flatMap((i) => b.subs[i.id] || [])] }]} /></div>`;

// ---------- Files ----------
export function FilesView({ b, items }) {
  const ids = new Set(items.flatMap((i) => [i.id, ...(b.subs[i.id] || []).map((s) => s.id)])), files = b.files.filter((f) => ids.has(f.item_id)).reverse();
  if (!files.length) return html`<${Empty} title="No files yet"><p>Open a task and use its Files tab to add some.</p><//>`;
  return html`<div class="gallery">${files.map((f) => html`<figure key=${f.id}><a href=${`/api/files/${f.id}`} target="_blank" rel="noopener">${/\.(png|jpe?g|gif|webp)$/i.test(f.name) ? html`<img src=${`/api/files/${f.id}`} alt=${f.name} loading="lazy" />` : html`<span class="file-ext big">${f.name.split('.').pop().slice(0, 4)}</span>`}</a><figcaption><b>${f.name}</b><button class="plain muted" onClick=${() => openItem(f.item_id)}>${b.byId[f.item_id]?.name}</button><small class="muted">${fmtSize(f.size)}</small></figcaption></figure>`)}</div>`;
}

// ---------- Form builder ----------
const FORM_TYPES = ['text', 'longtext', 'email', 'phone', 'number', 'date', 'link', 'status', 'tags', 'checkbox', 'rating'];
export function FormBuilder({ b, view, edit }) {
  const [c, set] = useState({ open: true, title: b.board.name, about: '', nameLabel: '', fields: [], ...view.config });
  const link = `${location.origin}/f/${view.form_token}`, up = (ch) => set({ ...c, ...ch }), can = b.columns.filter((x) => FORM_TYPES.includes(x.type)), dirty = JSON.stringify(c) !== JSON.stringify({ open: true, title: b.board.name, about: '', nameLabel: '', fields: [], ...view.config });
  return html`<div class="form-build stack"><div class="row wrap"><input class="grow" readOnly value=${link} aria-label="Form link" onFocus=${(e) => e.target.select()} /><button class="btn" onClick=${() => copy(link)}>Copy link</button><a class="btn" href=${link} target="_blank" rel="noopener">Open form</a></div><p class="muted">${c.open ? 'Anyone with this link can send a response without an account. Each response becomes a task on this board.' : 'The form is closed and takes no responses.'}</p>
    <fieldset disabled=${!edit} class="stack"><label class="check"><input type="checkbox" checked=${c.open} onChange=${(e) => up({ open: e.target.checked })} /> Accept responses</label><label class="field"><span>Form title</span><input value=${c.title} maxlength="120" onInput=${(e) => up({ title: e.target.value })} /></label><label class="field"><span>Introduction</span><textarea rows="2" maxlength="1000" value=${c.about} onInput=${(e) => up({ about: e.target.value })}></textarea></label><label class="field"><span>Question for the task name</span><input value=${c.nameLabel} placeholder="What do you need?" onInput=${(e) => up({ nameLabel: e.target.value })} /></label><label class="field"><span>Add responses to</span><select value=${c.group || b.groups[0].id} onChange=${(e) => up({ group: e.target.value })}>${b.groups.map((g) => html`<option value=${g.id}>${g.title}</option>`)}</select></label>
    <div><h3>Questions</h3>${can.map((x) => { const f = c.fields.find((y) => y.id === x.id); return html`<div class="row line" key=${x.id}><label class="check grow"><input type="checkbox" checked=${!!f} onChange=${() => up({ fields: f ? c.fields.filter((y) => y !== f) : [...c.fields, { id: x.id }] })} /> ${x.title}</label>${f && html`<label class="check"><input type="checkbox" checked=${!!f.required} onChange=${(e) => up({ fields: c.fields.map((y) => (y === f ? { ...f, required: e.target.checked } : y)) })} /> Required</label>`}</div>`; })}${!can.length && html`<p class="muted">Add text, email or date columns to the board to ask more questions.</p>`}</div>
    ${edit && html`<div class="actions"><button class="btn primary" disabled=${!dirty} onClick=${async () => { if (await save('PATCH', `/views/${view.id}`, { config: c })) toast('Form saved'); }}>Save form</button></div>`}</fieldset></div>`;
}
