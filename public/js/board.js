import { html, S, Icon, Avatar, People, Chip, Opt, Switch, Empty, Link, memo, emit, save, api, bulk, pop, modal, ask, confirmBox, toast, go, loadBoard, patchItem, index, ctxOf, useState, useEffect, useRef, plural, setVal } from './lib.js';
import { COLUMN_TYPES, COLORS, COMPUTED, matchFilter, sortItems, displayValue, fmtNumber, evalFormula, timeTotal, fmtDuration, isDone, defaultSettings, compileFormula } from './shared.js';
import { Cell, Colors, editLabels, LabelPicker, PeoplePicker } from './cells.js';
import { Kanban, Calendar, Timeline, ChartView, Workload, FilesView, FormBuilder } from './views.js';
import { ItemPanel } from './item.js';
import { openAutomations } from './automations.js';
import { InviteForm } from './pages.js';
import { importCsv, exportCsv } from './csv.js';

export const VIEWS = { table: ['Table', 'board'], kanban: ['Kanban', 'menu'], calendar: ['Calendar', 'cal'], timeline: ['Timeline', 'sort'], chart: ['Chart', 'chart'], workload: ['Workload', 'team'], files: ['Files', 'clip'], form: ['Form', 'work'] };
const blank = { filters: [], sort: [], hidden: [], people: [] };
export const viewState = (v) => S.vs[v.id] || { ...blank, ...v.config };
export const setView = (v, change) => { S.vs[v.id] = { ...viewState(v), ...change }; emit(); };

/** Tasks left after search, people and filters. A task stays when one of its subtasks matches. */
export function visible(b, vs) {
  const q = (vs.search || '').toLowerCase(), people = b.columns.filter((c) => c.type === 'people');
  const ok = (i) => {
    const ctx = ctxOf(i, b);
    if (q && !i.name.toLowerCase().includes(q) && !b.columns.some((c) => displayValue(c, i, ctx).toLowerCase().includes(q))) return false;
    if (vs.people?.length && !people.some((c) => (i.vals[c.id] || []).some((u) => vs.people.includes(u)))) return false;
    return (vs.filters || []).every((f) => matchFilter(f, i, b.columns, ctx));
  };
  const plain = !q && !vs.people?.length && !vs.filters?.length;
  const list = b.items.filter((i) => !i.parent_id && (plain || ok(i) || (b.subs[i.id] || []).some(ok)));
  return sortItems(list, vs.sort, b.columns, { users: S.usersById, items: b.byId, columns: b.columns, subsOf: (id) => b.subs[id] || [] });
}

export function BoardPage() {
  const [, id, , itemId] = S.route;
  useEffect(() => { if (S.board?.board.id !== id) { S.board = null; S.boardError = null; } S.picked = new Set(); emit(); loadBoard(id); }, [id]);
  const b = S.board;
  if (S.boardError) return html`<${Empty} title="This board isn't available"><p>${S.boardError}</p><${Link} to="/" class="btn">Go to My work<//><//>`;
  if (!b || b.board.id !== id) return html`<div class="loading">Opening board…</div>`;
  const wanted = new URLSearchParams(location.search).get('view');
  const view = b.views.find((v) => v.id === wanted) || b.views[0], edit = b.board.access === 'edit';
  const vs = viewState(view), items = visible(b, vs), item = itemId && b.byId[itemId];
  const V = { table: Table, kanban: Kanban, calendar: Calendar, timeline: Timeline, chart: ChartView, workload: Workload, files: FilesView, form: FormBuilder }[view.type];
  return html`<div class="board"><${Head} b=${b} edit=${edit} /><${Tabs} b=${b} view=${view} edit=${edit} />
    ${view.type !== 'form' && html`<${Tools} b=${b} view=${view} vs=${vs} edit=${edit} shown=${items.length} />`}
    <div class="view view-${view.type}"><${V} key=${view.id} b=${b} view=${view} vs=${vs} items=${items} edit=${edit} /></div>
    ${S.picked.size > 0 && edit && html`<${BulkBar} b=${b} />`}
    ${itemId && html`<${ItemPanel} key=${itemId} b=${b} item=${item} edit=${edit} />`}</div>`;
}
export const openItem = (id) => go(id ? `/board/${S.board.board.id}/item/${id}${location.search}` : `/board/${S.board.board.id}${location.search}`);

function Head({ b, edit }) {
  const fav = S.favorites.includes(b.board.id), { board } = b;
  const members = board.privacy === 'private' ? b.members.map((m) => m.user_id) : S.users.filter((u) => u.status === 'active' && u.role !== 'guest').map((u) => u.id).concat(b.members.map((m) => m.user_id));
  return html`<header class="board-head"><div class="grow"><h1>${board.privacy === 'private' && html`<span title="Private board"><${Icon} n="lock" s=${18} /></span>`}${board.name}
      <button class="icon-btn ${fav ? 'fav' : ''}" aria-label=${fav ? 'Remove from favourites' : 'Add to favourites'} aria-pressed=${fav} onClick=${() => save('POST', `/boards/${board.id}/favorite`, { on: !fav }, () => { S.favorites = fav ? S.favorites.filter((x) => x !== board.id) : [...S.favorites, board.id]; })}><${Icon} n="star" fill=${fav} /></button></h1>
      ${board.description && html`<p class="muted">${board.description}</p>`}</div>
    <button class="plain" onClick=${() => openMembers()} aria-label="People on this board"><${People} ids=${[...new Set(members)]} max=${4} s=${28} /></button>
    ${edit && html`<button class="btn" onClick=${() => openAutomations()}><${Icon} n="bolt" /> Automations${b.automations.length > 0 && html` <span class="count">${b.automations.filter((a) => a.enabled).length}</span>`}</button>`}
    <button class="btn" onClick=${() => openActivity(board.id)}><${Icon} n="eye" /> Activity</button>
    <button class="icon-btn" aria-label="Board options" onClick=${(e) => pop(e, (close) => { const act = (f) => () => { close(); f(); }; return html`<div class="opts">
      ${edit && html`<${Opt} onClick=${act(() => editBoard(board))}>Name and description<//>`}
      ${edit && html`<${Opt} onClick=${act(() => openMembers())}>People and privacy<//>`}
      ${['admin', 'member'].includes(S.me.role) && html`<${Opt} onClick=${act(() => duplicate(board))}>Duplicate board<//>`}
      ${edit && html`<${Opt} onClick=${act(() => importCsv(b))}>Import from a CSV file<//>`}
      <${Opt} onClick=${act(() => exportCsv(b))}>Export to a CSV file<//>
      ${board.own && html`<${Opt} danger onClick=${act(async () => { if (await confirmBox('Delete this board?', `"${board.name}" and its tasks move to the trash. You can restore them from there.`)) { if (await save('DELETE', `/boards/${board.id}`)) go('/'); } })}>Delete board<//>`}</div>`; }, { align: 'end', label: 'Board options' })}><${Icon} n="more" /></button></header>`;
}
const editBoard = (board) => modal('Name and description', (close) => html`<form class="stack" onSubmit=${async (e) => { e.preventDefault(); if (await save('PATCH', `/boards/${board.id}`, { name: e.target.name.value, description: e.target.description.value })) close(); }}><label class="field"><span>Board name</span><input name="name" maxlength="120" defaultValue=${board.name} required /></label><label class="field"><span>Description</span><textarea name="description" rows="3" maxlength="2000" defaultValue=${board.description}></textarea></label><div class="actions"><button type="button" class="btn" onClick=${close}>Cancel</button><button class="btn primary">Save</button></div></form>`, { small: true });
const duplicate = (board) => modal('Duplicate board', (close) => { const mk = async (items) => { close(); const r = await save('POST', `/boards/${board.id}/duplicate`, { items }); if (r) { go(`/board/${r.id}`); toast('Board duplicated'); } }; return html`<p class="muted">The copy keeps columns, groups, views and automations. Files and updates stay on the original.</p><div class="actions"><button class="btn" onClick=${() => mk(false)}>Without tasks</button><button class="btn primary" onClick=${() => mk(true)}>With tasks</button></div>`; }, { small: true });

function openMembers() {
  modal('People and privacy', () => html`<${Members} />`);
}
function Members() {
  const b = S.board; if (!b) return null;
  const { board, members } = b, own = board.own, priv = board.privacy === 'private';
  const on = new Set(members.map((m) => m.user_id)), rest = S.users.filter((u) => u.status === 'active' && !on.has(u.id));
  const url = `/boards/${board.id}/members/`;
  return html`<div class="stack"><div class="segmented" role="group" aria-label="Privacy">${[['open', 'Open to the team'], ['private', 'Private']].map(([k, t]) => html`<button aria-pressed=${board.privacy === k} disabled=${!own} onClick=${() => save('PATCH', `/boards/${board.id}`, { privacy: k })}>${t}</button>`)}</div>
    <p class="muted">${priv ? 'Only the people listed below can see this board.' : 'Everyone on the team can see this board. Guests only see it if they are listed below.'}</p>
    <div class="list">${members.map((m) => { const u = S.usersById[m.user_id]; return u && html`<div class="row line" key=${u.id}><${Avatar} u=${u} /><span class="grow">${u.name}${u.role === 'guest' ? html` <small class="muted">guest</small>` : ''}</span><select aria-label=${`Role of ${u.name}`} value=${m.role} disabled=${!own} onChange=${(e) => save('PUT', url + u.id, { role: e.target.value })}><option value="owner">Owner</option><option value="editor">Can edit</option><option value="viewer">Can view</option></select>${(own || u.id === S.me.id) && html`<button class="icon-btn" aria-label=${`Remove ${u.name}`} onClick=${() => save('DELETE', url + u.id)}><${Icon} n="x" /></button>`}</div>`; })}</div>
    ${board.access === 'edit' && html`${rest.length > 0 && html`<button class="btn start" onClick=${(e) => pop(e, (close) => html`<div class="opts">${rest.map((u) => html`<button class="opt" onClick=${() => { close(); save('PUT', url + u.id, { role: 'editor' }); }}><${Avatar} u=${u} s=${22} /><span>${u.name}</span></button>`)}</div>`)}><${Icon} n="plus" /> Add a teammate</button>`}
    ${['admin', 'member'].includes(S.me.role) && html`<h3>Invite someone new to this board</h3><${InviteForm} board=${board.id} />`}`}</div>`;
}
export const ACT = { created: (a) => html`added the task`, value: (a) => html`changed <b>${a.field}</b> ${a.old && html`from <q>${a.old}</q>`} to <q>${a.new || 'empty'}</q>`, renamed: (a) => html`renamed it from <q>${a.old}</q>`, moved: (a) => html`moved it from <q>${a.old}</q> to <q>${a.new}</q>`, deleted: () => 'deleted the task', restored: () => 'restored the task', archived: () => 'archived the task', unarchived: () => 'restored the task from the archive', update: (a) => html`posted <q>${a.new}</q>`, file_added: (a) => html`added the file <q>${a.new}</q>`, file_deleted: (a) => html`deleted the file <q>${a.old}</q>`, column_added: (a) => html`added the column <q>${a.new}</q>`, column_deleted: (a) => html`deleted the column <q>${a.old}</q>`, group_added: (a) => html`added the group <q>${a.new}</q>`, group_deleted: (a) => html`deleted the group <q>${a.old}</q>`, imported: (a) => html`imported ${a.new}` };
export const ActivityList = ({ rows, withItem }) => html`<ol class="activity">${rows.map((a) => html`<li key=${a.id}><${Avatar} u=${S.usersById[a.user_id]} s=${24} /><div><b>${S.usersById[a.user_id]?.name || (a.auto ? 'An automation' : 'Form')}</b>${a.auto && a.user_id ? ' (automation)' : ''} ${(ACT[a.kind] || (() => a.kind))(a)}${withItem && a.item_name && html`<span class="muted"> in ${a.item_name}</span>`}<time>${new Date(a.created_at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</time></div></li>`)}</ol>`;
function openActivity(id) { modal('Board activity', () => html`<${Activity} id=${id} />`); }
function Activity({ id }) {
  const [rows, set] = useState(null), [end, setEnd] = useState(false);
  const more = async () => { try { const r = await api('GET', `/boards/${id}/activity${rows?.length ? `?before=${rows.at(-1).id}` : ''}`); set([...(rows || []), ...r]); setEnd(r.length < 60); } catch (e) { toast(e.message, { error: true }); } };
  useEffect(() => { more(); }, []);
  return html`${rows ? html`<${ActivityList} rows=${rows} withItem=${true} />` : 'Loading…'}${rows && !end && html`<button class="btn" onClick=${more}>Show earlier activity</button>`}`;
}

// ---------- View tabs and toolbar ----------
function Tabs({ b, view, edit }) {
  const base = `/board/${b.board.id}`;
  const add = async (type, close) => { close(); const r = await save('POST', `/boards/${b.board.id}/views`, { type, name: VIEWS[type][0], config: type === 'form' ? { open: true, title: b.board.name, fields: b.columns.filter((c) => ['email', 'longtext', 'date'].includes(c.type)).map((c) => ({ id: c.id })) } : {} }); if (r) { await loadBoard(); go(`${base}?view=${r.id}`); } };
  return html`<nav class="tabs" aria-label="Views">${b.views.map((v) => html`<span class="tab ${v.id === view.id ? 'on' : ''}" key=${v.id}><${Link} to=${`${base}?view=${v.id}`} aria-current=${v.id === view.id ? 'page' : undefined}><${Icon} n=${VIEWS[v.type][1]} /> ${v.name}<//>${edit && v.id === view.id && html`<button class="icon-btn tiny" aria-label=${`Options for ${v.name}`} onClick=${(e) => pop(e, (close) => html`<div class="opts"><${Opt} onClick=${async () => { close(); const n = await ask('Rename view', 'View name', v.name); if (n) save('PATCH', `/views/${v.id}`, { name: n }); }}>Rename<//>${b.views.length > 1 && html`<${Opt} danger onClick=${async () => { close(); if (await confirmBox('Delete this view?', `"${v.name}" goes away for everyone. The tasks stay.`)) { go(base); save('DELETE', `/views/${v.id}`); } }}>Delete view<//>`}</div>`)}><${Icon} n="down" s=${14} /></button>`}</span>`)}
    ${edit && html`<button class="btn ghost" onClick=${(e) => pop(e, (close) => html`<div class="opts">${Object.entries(VIEWS).map(([k, [t, i]]) => html`<${Opt} icon=${i} onClick=${() => add(k, close)}>${t}<//>`)}</div>`)}><${Icon} n="plus" /> Add view</button>`}</nav>`;
}
function Tools({ b, view, vs, edit, shown }) {
  const total = b.items.filter((i) => !i.parent_id).length, hideable = view.type === 'table';
  const cfg = { ...blank, ...view.config };
  const dirty = ['filters', 'sort', 'hidden', 'people'].some((k) => JSON.stringify(vs[k]) !== JSON.stringify(cfg[k]));
  return html`<div class="tools">${edit && html`<button class="btn primary" onClick=${async () => { const r = await save('POST', `/boards/${b.board.id}/items`, { name: 'New task', top: true, group: b.groups[0].id }); if (r) { await loadBoard(); openItem(r.id); } }}><${Icon} n="plus" /> New task</button>`}
    <label class="search"><${Icon} n="search" /><input placeholder="Search this board" value=${vs.search || ''} onInput=${(e) => setView(view, { search: e.target.value })} aria-label="Search this board" /></label>
    <button class="btn ghost ${vs.people.length ? 'active' : ''}" onClick=${(e) => pop(e, () => html`<${PeoplePicker} value=${viewState(view).people} set=${(p) => setView(view, { people: p })} />`, { label: 'Filter by person' })}>${vs.people.length ? html`<${People} ids=${vs.people} s=${20} />` : html`<${Icon} n="team" />`} Person</button>
    <button class="btn ghost ${vs.filters.length ? 'active' : ''}" onClick=${(e) => pop(e, () => html`<${Filters} view=${view} />`, { width: 420, label: 'Filters' })}><${Icon} n="filter" /> Filter${vs.filters.length > 0 && ` (${vs.filters.length})`}</button>
    <button class="btn ghost ${vs.sort.length ? 'active' : ''}" onClick=${(e) => pop(e, () => html`<${Sorts} view=${view} />`, { width: 320, label: 'Sort' })}><${Icon} n="sort" /> Sort${vs.sort.length > 0 && ` (${vs.sort.length})`}</button>
    ${hideable && html`<button class="btn ghost ${vs.hidden.length ? 'active' : ''}" onClick=${(e) => pop(e, () => { const h = viewState(view).hidden; return html`<div class="opts">${S.board.columns.map((c) => html`<label class="opt"><input type="checkbox" checked=${!h.includes(c.id)} onChange=${() => setView(view, { hidden: h.includes(c.id) ? h.filter((x) => x !== c.id) : [...h, c.id] })} /><span>${c.title}</span></label>`)}</div>`; }, { label: 'Columns shown' })}><${Icon} n="eye" /> Columns${vs.hidden.length > 0 && ` (${vs.hidden.length} hidden)`}</button>`}
    ${shown < total && html`<span class="muted">${shown} of ${total} shown</span>`}
    ${dirty && html`<button class="btn small" onClick=${() => { delete S.vs[view.id]; emit(); }}>Reset</button>${edit && html`<button class="btn small" title="Everyone will see this view with these filters" onClick=${async () => { const { search, ...c } = vs; if (await save('PATCH', `/views/${view.id}`, { config: { ...view.config, ...c } }, () => { view.config = { ...view.config, ...c }; delete S.vs[view.id]; })) toast('View saved for everyone'); }}>Save to view</button>`}`}</div>`;
}
const opsFor = (c) => (!c || ['text', 'longtext', 'email', 'phone', 'link', 'file', 'dependency', 'created', 'updated', 'progress', 'time'].includes(c.type) ? [['has', 'contains'], ['not', "doesn't contain"]] : ['status', 'tags', 'people'].includes(c.type) ? [['is', 'is any of'], ['not', 'is none of']] : ['date', 'timeline'].includes(c.type) ? [['range', 'is'], ['before', 'is before'], ['after', 'is after']] : ['number', 'rating', 'formula'].includes(c.type) ? [['gt', 'is more than'], ['lt', 'is less than'], ['has', 'contains']] : []).concat([['empty', 'is empty'], ['filled', 'is not empty']]);
function Filters({ view }) {
  const b = S.board, vs = viewState(view), set = (filters) => setView(view, { filters });
  const up = (i, ch) => set(vs.filters.map((f, j) => (j === i ? { ...f, ...ch } : f)));
  const start = (id) => { const c = b.columns.find((x) => x.id === id), op = opsFor(c)[0][0]; return { col: id, op, val: ['status', 'tags', 'people'].includes(c?.type) ? [] : op === 'range' ? 'week' : '' }; };
  return html`<div class="pad stack">${vs.filters.map((f, i) => { const c = b.columns.find((x) => x.id === f.col); if (f.col !== 'name' && !c) return null; return html`<div class="row filter" key=${i}><select aria-label="Column" value=${f.col} onChange=${(e) => up(i, start(e.target.value))}><option value="name">Name</option>${b.columns.map((x) => html`<option value=${x.id}>${x.title}</option>`)}</select><select aria-label="Rule" value=${f.op} onChange=${(e) => up(i, { op: e.target.value, val: e.target.value === 'range' ? 'week' : ['date', 'timeline'].includes(c?.type) ? '' : f.val })}>${opsFor(c).map(([k, t]) => html`<option value=${k}>${t}</option>`)}</select>
      ${!['empty', 'filled'].includes(f.op) && (['status', 'tags'].includes(c?.type) ? html`<button class="btn small grow" onClick=${(e) => pop(e, (close) => html`<${LabelPicker} col=${c} multi=${true} canEdit=${false} value=${viewState(view).filters[i]?.val} set=${(val) => up2(view, i, { val })} close=${close} />`)}>${f.val?.length ? c.settings.labels.filter((l) => f.val.includes(l.id)).map((l) => l.name).join(', ') : 'Choose'}</button>` : c?.type === 'people' ? html`<button class="btn small grow" onClick=${(e) => pop(e, () => html`<${PeoplePicker} value=${viewState(view).filters[i]?.val} set=${(val) => up2(view, i, { val })} />`)}>${f.val?.length ? html`<${People} ids=${f.val} s=${20} />` : 'Choose'}</button>` : f.op === 'range' ? html`<select aria-label="When" value=${f.val} onChange=${(e) => up(i, { val: e.target.value })}><option value="overdue">overdue</option><option value="today">today</option><option value="week">in the next 7 days</option><option value="month">in the next 30 days</option></select>` : html`<input class="grow" aria-label="Value" type=${['before', 'after'].includes(f.op) ? 'date' : 'text'} value=${f.val} onInput=${(e) => up(i, { val: e.target.value })} />`)}
      <button class="icon-btn" aria-label="Remove filter" onClick=${() => set(vs.filters.filter((_, j) => j !== i))}><${Icon} n="x" /></button></div>`; })}
    ${!vs.filters.length && html`<p class="muted">Show only the tasks that match every rule you add.</p>`}<button class="btn ghost start" onClick=${() => set([...vs.filters, start((b.columns.find((c) => c.type === 'status') || { id: 'name' }).id)])}><${Icon} n="plus" /> Add a rule</button></div>`;
}
const up2 = (view, i, ch) => setView(view, { filters: viewState(view).filters.map((f, j) => (j === i ? { ...f, ...ch } : f)) });
function Sorts({ view }) {
  const b = S.board, vs = viewState(view), set = (sort) => setView(view, { sort });
  return html`<div class="pad stack">${vs.sort.map((s, i) => html`<div class="row" key=${i}><select class="grow" aria-label="Sort by" value=${s.col} onChange=${(e) => set(vs.sort.map((x, j) => (j === i ? { ...x, col: e.target.value } : x)))}><option value="name">Name</option>${b.columns.map((c) => html`<option value=${c.id}>${c.title}</option>`)}</select><select aria-label="Direction" value=${s.dir} onChange=${(e) => set(vs.sort.map((x, j) => (j === i ? { ...x, dir: e.target.value } : x)))}><option value="asc">Ascending</option><option value="desc">Descending</option></select><button class="icon-btn" aria-label="Remove sort" onClick=${() => set(vs.sort.filter((_, j) => j !== i))}><${Icon} n="x" /></button></div>`)}
    <button class="btn ghost start" onClick=${() => set([...vs.sort, { col: 'name', dir: 'asc' }])}><${Icon} n="plus" /> ${vs.sort.length ? 'Then sort by' : 'Sort by a column'}</button></div>`;
}

// ---------- Table ----------
const drag = { id: null, kind: null };
const shut = new Set(JSON.parse(localStorage.getItem('wt-shut') || '[]'));
function Table({ b, view, vs, items, edit }) {
  const cols = b.columns.filter((c) => !vs.hidden.includes(c.id));
  const by = {}; for (const i of items) (by[i.group_id] ||= []).push(i);
  const filtered = vs.search || vs.filters.length || vs.people.length;
  return html`<div class="table-scroll">${b.groups.map((g, i) => (filtered && !by[g.id] ? null : html`<${Group} key=${g.id} g=${g} first=${!i} last=${i === b.groups.length - 1} rows=${by[g.id] || []} b=${b} cols=${cols} view=${view} vs=${vs} edit=${edit} />`))}
    ${filtered && !items.length && html`<${Empty} title="No tasks match"><p>Change the search or filters to see more.</p><//>`}
    ${edit && html`<button class="btn ghost add-group" onClick=${async () => { const n = await ask('Add a group', 'Group name', '', 'Add group'); if (n) save('POST', `/boards/${b.board.id}/groups`, { title: n }); }}><${Icon} n="plus" /> Add group</button>`}</div>`;
}
const NAME_W = 340;
function Group({ g, first, last, rows, b, cols, view, vs, edit }) {
  const [closed, setClosed] = useState(shut.has(g.id)), [over, setOver] = useState(false);
  const flip = () => { closed ? shut.delete(g.id) : shut.add(g.id); localStorage.setItem('wt-shut', JSON.stringify([...shut])); setClosed(!closed); };
  const path = `/boards/${b.board.id}/groups/${g.id}`, all = rows.length > 0 && rows.every((r) => S.picked.has(r.id));
  const width = 56 + NAME_W + cols.reduce((a, c) => a + c.width, 0) + 48;
  const dropAt = (before) => { if (drag.kind !== 'item' || !drag.id || drag.id === before) return; const id = drag.id; drag.id = null; if (vs.sort.length) toast('Clear the sort to arrange tasks by hand.', { error: true }); moveTo(id, g.id, before); };
  return html`<section class="group" style=${{ '--g': g.color, minWidth: width + 'px' }} onDragOver=${(e) => { if (drag.kind === 'item') { e.preventDefault(); setOver(true); } }} onDragLeave=${() => setOver(false)} onDrop=${(e) => { e.preventDefault(); setOver(false); dropAt(null); }}>
    <div class="group-head"><button class="icon-btn" aria-expanded=${!closed} aria-label=${`${closed ? 'Expand' : 'Collapse'} ${g.title}`} onClick=${flip}><${Icon} n=${closed ? 'right' : 'down'} /></button><h2>${g.title}</h2><span class="muted">${plural(rows.length, 'task')}</span>
      ${edit && html`<button class="icon-btn" aria-label=${`Options for ${g.title}`} onClick=${(e) => pop(e, (close) => { const act = (f) => () => { close(); f(); }; return html`<div class="opts"><${Opt} onClick=${act(async () => { const n = await ask('Rename group', 'Group name', g.title); if (n) save('PATCH', path, { title: n }); })}>Rename<//>${!first && html`<${Opt} onClick=${act(() => save('PATCH', path, { move: -1 }))}>Move up<//>`}${!last && html`<${Opt} onClick=${act(() => save('PATCH', path, { move: 1 }))}>Move down<//>`}<div class="pad"><${Colors} value=${g.color} set=${(c) => { close(); save('PATCH', path, { color: c }, () => { b.groups = b.groups.map((x) => (x.id === g.id ? { ...x, color: c } : x)); }); }} /></div>${b.groups.length > 1 && html`<${Opt} danger onClick=${act(async () => { if (await save('DELETE', path)) toast(`${g.title} moved to the trash`, { undo: () => save('POST', `${path}/restore`) }); })}>Delete group and its tasks<//>`}</div>`; })}><${Icon} n="more" /></button>`}</div>
    ${!closed && html`<div class="grid ${over ? 'over' : ''}" role="table" aria-label=${g.title}>
      <div class="tr head" role="row"><div class="stick"><span class="tick">${edit && html`<input type="checkbox" aria-label=${`Select all in ${g.title}`} checked=${all} onChange=${() => { rows.forEach((r) => (all ? S.picked.delete(r.id) : S.picked.add(r.id))); S.picked = new Set(S.picked); emit(); }} />`}</span><span class="name" style=${{ width: NAME_W + 'px' }}>Task</span></div>${cols.map((c) => html`<${ColHead} key=${c.id} c=${c} b=${b} view=${view} vs=${vs} edit=${edit} />`)}
        ${edit && html`<button class="icon-btn add-col" aria-label="Add column" onClick=${(e) => addColumn(e, b)}><${Icon} n="plus" /></button>`}</div>
      ${rows.map((r) => html`<${Rows} key=${r.id} item=${r} b=${b} cols=${cols} edit=${edit} dropAt=${dropAt} />`)}
      ${edit && html`<${AddRow} label="Add a task" add=${(name) => save('POST', `/boards/${b.board.id}/items`, { name, group: g.id })} />`}
      ${rows.length > 0 && html`<div class="tr foot"><div class="stick"><span class="tick"></span><span class="name" style=${{ width: NAME_W + 'px' }}></span></div>${cols.map((c) => html`<div class="cell" key=${c.id} style=${{ width: c.width + 'px' }}><${Summary} c=${c} rows=${rows} b=${b} /></div>`)}</div>`}</div>`}</section>`;
}
export function moveTo(id, groupId, before) {
  save('PATCH', `/items/${id}`, { group: groupId, before }, () => { const b = S.board, it = { ...b.byId[id], group_id: groupId }; const rest = b.items.filter((i) => i.id !== id); const at = before ? rest.findIndex((i) => i.id === before) : rest.length; rest.splice(at < 0 ? rest.length : at, 0, it); b.items = rest.map((i) => (i.parent_id === id ? { ...i, group_id: groupId } : i)); index(b); });
}
function AddRow({ label, add, sub }) {
  const [v, set] = useState('');
  const go2 = (e) => { const n = e.target.value.trim(); if (n) { e.target.value = ''; set(''); add(n); } };
  return html`<div class="tr add ${sub ? 'sub' : ''}"><div class="stick"><span class="tick"></span><input class="name" placeholder=${label} aria-label=${label} maxlength="500" value=${v} onInput=${(e) => set(e.target.value)} onKeyDown=${(e) => { if (e.key === 'Enter') go2(e); if (e.key === 'Escape') { e.target.value = ''; set(''); } }} onBlur=${go2} /></div></div>`;
}
function Rows({ item, b, cols, edit, dropAt }) {
  const subs = b.subs[item.id] || [], open = S.open.has(item.id);
  // "deps" makes a row redraw when something it shows but doesn't own changes.
  const deps = cols.some((c) => c.type === 'dependency') ? b.byId : null;
  return html`<${Row} item=${item} subs=${subs.length ? subs : NONE} files=${b.filesBy[item.id]} open=${open} picked=${S.picked.has(item.id)} columns=${b.columns} cols=${cols.map((c) => c.id + c.width).join()} list=${cols} users=${S.usersById} deps=${deps} edit=${edit} drop=${dropAt} />
    ${open && html`${subs.map((s) => html`<${Row} key=${s.id} item=${s} subs=${NONE} sub=${true} files=${b.filesBy[s.id]} picked=${S.picked.has(s.id)} columns=${b.columns} cols=${cols.map((c) => c.id + c.width).join()} list=${cols} users=${S.usersById} deps=${deps} edit=${edit} />`)}${edit && html`<${AddRow} sub=${true} label="Add a subtask" add=${(name) => save('POST', `/boards/${b.board.id}/items`, { name, parent: item.id })} />`}`}`;
}
const NONE = [];
const rowDrop = {};
class RowBase extends memo(RowView) { shouldComponentUpdate(n) { const p = this.props; return ['item', 'subs', 'files', 'open', 'picked', 'columns', 'cols', 'users', 'deps', 'edit'].some((k) => k === 'subs' ? n.subs.length !== p.subs.length || n.subs.some((s, i) => s !== p.subs[i]) : n[k] !== p[k]); } }
const Row = RowBase;
function RowView({ item, subs, open, picked, list, edit, sub, drop }) {
  const [over, setOver] = useState(false);
  rowDrop[item.id] = drop;
  return html`<div class="tr ${picked ? 'picked' : ''} ${sub ? 'sub' : ''} ${over ? 'drop' : ''}" role="row" onDragOver=${(e) => { if (drag.kind === 'item' && !sub && drag.id !== item.id) { e.preventDefault(); setOver(true); } }} onDragLeave=${() => setOver(false)} onDrop=${(e) => { if (sub) return; e.preventDefault(); e.stopPropagation(); setOver(false); drop(item.id); }}>
    <div class="stick"><span class="tick">${edit && html`${!sub && html`<span class="grip" draggable="true" title="Drag to move" onDragStart=${(e) => { drag.id = item.id; drag.kind = 'item'; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', item.name); }} onDragEnd=${() => { drag.id = null; drag.kind = null; }}><${Icon} n="grip" s=${14} /></span>`}<input type="checkbox" aria-label=${`Select ${item.name}`} checked=${picked} onChange=${() => { S.picked = new Set(S.picked); picked ? S.picked.delete(item.id) : S.picked.add(item.id); emit(); }} />`}</span>
      <div class="name" style=${{ width: NAME_W + 'px' }}>${!sub && html`<button class="icon-btn tiny ${subs.length ? '' : 'faint'}" aria-expanded=${!!open} aria-label=${`${open ? 'Hide' : 'Show'} subtasks of ${item.name}`} onClick=${() => { S.open = new Set(S.open); open ? S.open.delete(item.id) : S.open.add(item.id); emit(); }}><${Icon} n=${open ? 'down' : 'right'} s=${14} /></button>`}
        <button class="title" title=${item.name} onClick=${() => openItem(item.id)}>${item.name}</button>${subs.length > 0 && html`<span class="count" title="Subtasks">${subs.length}</span>`}
        <button class="talk ${item.updates ? 'on' : ''}" aria-label=${`${plural(item.updates, 'update')} on ${item.name}`} onClick=${() => openItem(item.id)}><${Icon} n="chat" s=${15} />${item.updates || ''}</button>
        ${edit && html`<button class="icon-btn tiny row-more" aria-label=${`Options for ${item.name}`} onClick=${(e) => itemMenu(e, item)}><${Icon} n="more" s=${14} /></button>`}</div></div>
    ${list.map((c) => html`<${Cell} key=${c.id} item=${item} col=${c} edit=${edit} width=${c.width} />`)}</div>`;
}
export function itemMenu(e, item) {
  pop(e, (close) => { const act = (f) => () => { close(); f(); }, ids = [item.id]; return html`<div class="opts"><${Opt} icon="open" onClick=${act(() => openItem(item.id))}>Open<//><${Opt} onClick=${act(async () => { const n = await ask('Rename task', 'Task name', item.name); if (n) save('PATCH', `/items/${item.id}`, { name: n }, () => patchItem(item.id, { name: n })); })}>Rename<//>
    ${!item.parent_id && html`<${Opt} onClick=${act(async () => { const n = await ask('Add a subtask', 'Subtask name', '', 'Add'); if (n && await save('POST', `/boards/${item.board_id}/items`, { name: n, parent: item.id })) { S.open = new Set(S.open).add(item.id); emit(); } })}>Add subtask<//>`}
    <${Opt} onClick=${act(() => bulk(ids, { action: 'duplicate' }, 'Task duplicated'))}>Duplicate<//>${!item.parent_id && S.board.groups.filter((g) => g.id !== item.group_id).map((g) => html`<${Opt} onClick=${act(() => moveTo(item.id, g.id, null))}>Move to ${g.title}<//>`)}
    <${Opt} onClick=${act(() => bulk(ids, { action: 'archive' }, 'Task archived'))}>Archive<//><${Opt} danger icon="trash" onClick=${act(() => bulk(ids, { action: 'delete' }, 'Task moved to the trash'))}>Delete<//></div>`; }, { label: `Options for ${item.name}` });
}

function ColHead({ c, b, view, vs, edit }) {
  const path = `/boards/${b.board.id}/columns/${c.id}`, sort = vs.sort.find((s) => s.col === c.id), i = b.columns.findIndex((x) => x.id === c.id);
  const size = (e) => { e.preventDefault(); e.stopPropagation(); const x = e.clientX, w = c.width; let nw = w; const mv = (ev) => { nw = Math.max(70, Math.min(600, w + ev.clientX - x)); b.columns = b.columns.map((y) => (y.id === c.id ? { ...y, width: nw } : y)); emit(); }; const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); if (nw !== w) save('PATCH', path, { width: nw }); }; addEventListener('pointermove', mv); addEventListener('pointerup', up); };
  return html`<div class="cell th" role="columnheader" style=${{ width: c.width + 'px' }} draggable=${edit} onDragStart=${(e) => { drag.kind = 'col'; drag.id = c.id; e.dataTransfer.setData('text/plain', c.title); }} onDragEnd=${() => { drag.kind = null; }} onDragOver=${(e) => drag.kind === 'col' && e.preventDefault()} onDrop=${(e) => { if (drag.kind !== 'col') return; e.preventDefault(); e.stopPropagation(); if (drag.id !== c.id) save('PATCH', `/boards/${b.board.id}/columns/${drag.id}`, { before: c.id }); drag.kind = null; }}>
    <button class="plain" onClick=${(e) => pop(e, (close) => { const act = (f) => () => { close(); f(); }; return html`<div class="opts"><${Opt} on=${sort?.dir === 'asc'} onClick=${act(() => setView(view, { sort: [{ col: c.id, dir: 'asc' }] }))}>Sort ascending<//><${Opt} on=${sort?.dir === 'desc'} onClick=${act(() => setView(view, { sort: [{ col: c.id, dir: 'desc' }] }))}>Sort descending<//>${sort && html`<${Opt} onClick=${act(() => setView(view, { sort: [] }))}>Clear sort<//>`}<${Opt} onClick=${act(() => setView(view, { hidden: [...vs.hidden, c.id] }))}>Hide<//>
      ${edit && html`<hr /><${Opt} onClick=${act(async () => { const n = await ask('Rename column', 'Column name', c.title); if (n) save('PATCH', path, { title: n }); })}>Rename<//>${['status', 'tags'].includes(c.type) && html`<${Opt} onClick=${act(() => editLabels(c))}>Edit labels<//>`}${['number', 'formula'].includes(c.type) && html`<${Opt} onClick=${act(() => columnSettings(c, b))}>${c.type === 'formula' ? 'Edit formula' : 'Unit and total'}<//>`}
      ${i > 0 && html`<${Opt} onClick=${act(() => save('PATCH', path, { before: b.columns[i - 1].id }))}>Move left<//>`}${i < b.columns.length - 1 && html`<${Opt} onClick=${act(() => save('PATCH', path, { before: b.columns[i + 2]?.id ?? null }))}>Move right<//>`}
      <${Opt} danger icon="trash" onClick=${act(async () => { if (await save('DELETE', path)) toast(`${c.title} deleted`, { undo: () => save('POST', `${path}/restore`) }); })}>Delete column<//>`}</div>`; }, { label: `Options for ${c.title}` })}><span>${c.title}</span>${sort && html`<span class=${sort.dir === 'asc' ? 'flip' : ''}><${Icon} n="down" s=${12} /></span>`}</button>${edit && html`<i class="sizer" onPointerDown=${size} />`}</div>`;
}
function addColumn(e, b) {
  pop(e, (close) => html`<div class="opts tall">${Object.entries(COLUMN_TYPES).map(([k, t]) => html`<button class="opt two" onClick=${async () => { close(); if (k === 'formula') return columnSettings({ type: 'formula', settings: { formula: '' }, title: '' }, b, true); const c = await save('POST', `/boards/${b.board.id}/columns`, { type: k }); if (c) { await loadBoard(); if (k === 'status' || k === 'tags') editLabels(c); } }}><b>${t.name}</b><small>${t.hint}</small></button>`)}</div>`, { align: 'end', width: 290, label: 'Add a column' });
}
function columnSettings(c, b, fresh) {
  modal(c.type === 'formula' ? 'Formula' : `${c.title} settings`, (close) => html`<${ColSettings} c=${c} b=${b} fresh=${fresh} close=${close} />`, { small: c.type !== 'formula' });
}
function ColSettings({ c, b, fresh, close }) {
  const [f, setF] = useState(c.settings.formula || ''), box = useRef();
  let err = ''; if (c.type === 'formula' && f.trim()) try { compileFormula(f); } catch (e) { err = e.message; }
  const sample = !err && f.trim() && b.items[0] ? evalFormula({ ...c, settings: { formula: f } }, b.items[0], b.columns) : null;
  const put = (t) => { const el = box.current, a = el.selectionStart ?? f.length; setF(f.slice(0, a) + t + f.slice(el.selectionEnd ?? a)); el.focus(); };
  const submit = async (e) => { e.preventDefault(); const x = e.target, settings = c.type === 'formula' ? { formula: f } : { unit: x.unit.value, unitAt: x.unitAt.value, summary: x.summary.value }; const r = fresh ? await save('POST', `/boards/${b.board.id}/columns`, { type: c.type, title: x.title.value, settings }) : await save('PATCH', `/boards/${b.board.id}/columns/${c.id}`, { settings }); if (r) close(); };
  if (c.type === 'number') return html`<form class="stack" onSubmit=${submit}><div class="row"><label class="field grow"><span>Unit</span><input name="unit" maxlength="6" defaultValue=${c.settings.unit} placeholder="₹, $, h" /></label><label class="field"><span>Position</span><select name="unitAt" defaultValue=${c.settings.unitAt} value=${c.settings.unitAt}><option value="before">Before the number</option><option value="after">After the number</option></select></label></div><label class="field"><span>Show under each group</span><select name="summary" value=${c.settings.summary}><option value="sum">Total</option><option value="avg">Average</option><option value="min">Smallest</option><option value="max">Largest</option><option value="none">Nothing</option></select></label><div class="actions"><button class="btn primary">Save</button></div></form>`;
  return html`<form class="stack" onSubmit=${submit}>${fresh && html`<label class="field"><span>Column name</span><input name="title" required maxlength="60" /></label>`}<label class="field"><span>Formula</span><textarea ref=${box} rows="3" class="code" value=${f} onInput=${(e) => setF(e.target.value)} placeholder="{Hours} * 1500"></textarea></label><p class=${err ? 'late' : 'muted'} role="status">${err ? `${err}.` : sample !== null ? `For "${b.items[0].name}": ${sample}` : 'Use column names in curly brackets.'}</p>
    <div class="row wrap">${b.columns.filter((x) => x.id !== c.id).map((x) => html`<button type="button" class="btn small" onClick=${() => put(`{${x.title}}`)}>${x.title}</button>`)}</div><p class="muted">You can use + − * / and IF, SUM, AVERAGE, MIN, MAX, ROUND, ABS, DAYS, TODAY, CONCAT, AND, OR, NOT. Example: IF({Hours} > 10, "Large", "Small")</p><div class="actions"><button type="button" class="btn" onClick=${close}>Cancel</button><button class="btn primary" disabled=${!!err || !f.trim()}>Save</button></div></form>`;
}
export const Battery = ({ col, rows }) => { const n = rows.length; if (!n) return null; const parts = [...col.settings.labels, { id: null, name: 'No label', color: 'var(--line)' }].map((l) => ({ l, k: rows.filter((r) => (r.vals[col.id] ?? null) === l.id).length })).filter((p) => p.k); return html`<span class="battery">${parts.map(({ l, k }) => html`<i key=${l.id} title=${`${l.name}: ${k} of ${n}`} style=${{ flex: k, background: l.color }} />`)}</span>`; };
function Summary({ c, rows, b }) {
  if (c.type === 'status') return html`<${Battery} col=${c} rows=${rows} />`;
  if (c.type === 'number' || c.type === 'formula') {
    const v = rows.map((r) => (c.type === 'formula' ? evalFormula(c, r, b.columns) : r.vals[c.id])).filter((x) => typeof x === 'number'), how = c.settings.summary || 'sum';
    if (!v.length || how === 'none') return null;
    const s = v.reduce((x, y) => x + y, 0), r = how === 'avg' ? s / v.length : how === 'min' ? Math.min(...v) : how === 'max' ? Math.max(...v) : s;
    return html`<span class="num"><small class="muted">${{ sum: 'Total', avg: 'Avg', min: 'Min', max: 'Max' }[how]}</small> ${fmtNumber(r, c.settings)}</span>`;
  }
  if (c.type === 'time') { const s = rows.reduce((a, r) => a + timeTotal(r.vals[c.id]), 0); return s ? html`<span class="num"><small class="muted">Total</small> ${fmtDuration(s)}</span>` : null; }
  if (c.type === 'checkbox') return html`<span class="muted">${rows.filter((r) => r.vals[c.id]).length} of ${rows.length}</span>`;
  return null;
}

function BulkBar({ b }) {
  const ids = [...S.picked].filter((id) => b.byId[id]), clear = () => { S.picked = new Set(); emit(); };
  if (!ids.length) return null;
  const act = (body, msg) => { bulk(ids, body, msg); clear(); }, n = plural(ids.length, 'task');
  const cols = b.columns.filter((c) => ['status', 'people', 'date'].includes(c.type));
  return html`<div class="bulk" role="toolbar" aria-label="Selected tasks"><b>${n} selected</b>
    <button class="btn" onClick=${(e) => pop(e, (close) => html`<div class="opts">${b.groups.map((g) => html`<${Opt} onClick=${() => { close(); act({ action: 'move', group: g.id }, `${n} moved to ${g.title}`); }}>${g.title}<//>`)}</div>`)}>Move to</button>
    ${cols.map((c) => html`<button class="btn" key=${c.id} onClick=${(e) => pop(e, (close) => { const set = (v) => { close(); act({ action: 'value', col: c.id, value: v }, `${c.title} updated on ${n}`); }; return c.type === 'status' ? html`<${LabelPicker} col=${c} set=${set} close=${close} canEdit=${false} />` : c.type === 'people' ? html`<${PeoplePicker} value=${[]} set=${set} />` : html`<div class="pad"><input type="date" aria-label=${c.title} onChange=${(ev) => ev.target.value && set(ev.target.value)} /></div>`; })}>${c.title}</button>`)}
    <button class="btn" onClick=${() => act({ action: 'duplicate' }, `${n} duplicated`)}>Duplicate</button><button class="btn" onClick=${() => act({ action: 'archive' }, `${n} archived`)}>Archive</button><button class="btn danger" onClick=${() => act({ action: 'delete' }, `${n} moved to the trash`)}>Delete</button><button class="icon-btn" aria-label="Clear selection" onClick=${clear}><${Icon} n="x" /></button></div>`;
}
