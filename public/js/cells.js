import { html, S, Icon, Avatar, People, Chip, Opt, pop, setVal, save, patchItem, upload, ctxOf, fmtDay, fmtDue, fmtSize, useState, useEffect, useRef, toast, modal, ago, confirmBox, plural } from './lib.js';
import { today, addDays, evalFormula, progressOf, fmtNumber, fmtDuration, timeTotal, isDone, COLORS, label } from './shared.js';

const INLINE = { text: 'text', number: 'text', email: 'email', phone: 'tel' };

export function LabelPicker({ col, value, multi, set, close, canEdit = true }) {
  const [q, setQ] = useState('');
  const list = col.settings.labels.filter((l) => l.name.toLowerCase().includes(q.toLowerCase()));
  const has = (id) => (multi ? (value || []).includes(id) : value === id);
  const pick = (id) => { if (multi) set(has(id) ? value.filter((x) => x !== id) : [...(value || []), id]); else { set(id); close(); } };
  const make = async () => {
    const l = label(q.trim(), COLORS[col.settings.labels.length % COLORS.length]);
    const r = await save('PATCH', `/boards/${col.board_id}/columns/${col.id}`, { settings: { labels: [...col.settings.labels, l] } }, () => { col.settings = { labels: [...col.settings.labels, l] }; });
    if (r) { setQ(''); set(multi ? [...(value || []), l.id] : l.id); if (!multi) close(); }
  };
  return html`${(multi || col.settings.labels.length > 7) && html`<input class="pop-search" placeholder=${multi ? 'Find or add a tag' : 'Find a label'} value=${q} onInput=${(e) => setQ(e.target.value)} onKeyDown=${(e) => { if (e.key === 'Enter') { e.preventDefault(); if (list[0]) pick(list[0].id); else if (q.trim() && canEdit) make(); } }} />`}
    <div class="opts">${list.map((l) => html`<button type="button" class="opt" key=${l.id} aria-pressed=${has(l.id)} onClick=${() => pick(l.id)}><${Chip} l=${l} />${has(l.id) && html`<${Icon} n="check" />`}</button>`)}
    ${multi && q.trim() && !col.settings.labels.some((l) => l.name.toLowerCase() === q.trim().toLowerCase()) && canEdit && html`<${Opt} icon="plus" onClick=${make}>Add "${q.trim()}"<//>`}
    ${!multi && value && html`<${Opt} onClick=${() => { set(null); close(); }}>Clear<//>`}
    ${multi && !col.settings.labels.length && !q && html`<p class="muted pad">Type to add the first tag.</p>`}</div>
    ${canEdit && html`<div class="pop-foot"><button class="btn ghost" onClick=${() => { close(); editLabels(col); }}>Edit labels</button></div>`}`;
}
export function PeoplePicker({ value = [], set }) {
  const [q, setQ] = useState('');
  const list = S.users.filter((u) => (u.status === 'active' || value.includes(u.id)) && `${u.name} ${u.email || ''}`.toLowerCase().includes(q.toLowerCase())).sort((a, b) => value.includes(b.id) - value.includes(a.id));
  const flip = (id) => set(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
  return html`<input class="pop-search" placeholder="Find a teammate" value=${q} onInput=${(e) => setQ(e.target.value)} onKeyDown=${(e) => { if (e.key === 'Enter' && list[0]) { e.preventDefault(); flip(list[0].id); setQ(''); } }} />
    <div class="opts">${list.map((u) => html`<button type="button" class="opt" key=${u.id} aria-pressed=${value.includes(u.id)} onClick=${() => flip(u.id)}><${Avatar} u=${u} s=${22} /><span>${u.name}${u.id === S.me.id ? ' (you)' : ''}</span>${value.includes(u.id) && html`<${Icon} n="check" />`}</button>`)}${!list.length && html`<p class="muted pad">No one matches. Invite people from the Team page.</p>`}</div>`;
}
const DatePick = ({ v, set, close }) => html`<div class="pad stack"><input type="date" value=${v || ''} onChange=${(e) => set(e.target.value || null)} aria-label="Date" /><div class="row wrap">${[['Today', 0], ['Tomorrow', 1], ['Next week', 7]].map(([t, n]) => html`<button class="btn small" onClick=${() => { set(addDays(today(), n)); close(); }}>${t}</button>`)}${v && html`<button class="btn small" onClick=${() => { set(null); close(); }}>Clear</button>`}</div></div>`;
const RangePick = ({ v, set, close }) => html`<div class="pad stack"><label class="field"><span>Starts</span><input type="date" value=${v?.from || ''} onChange=${(e) => e.target.value && set({ from: e.target.value, to: v?.to && v.to >= e.target.value ? v.to : e.target.value })} /></label><label class="field"><span>Ends</span><input type="date" value=${v?.to || ''} min=${v?.from} onChange=${(e) => e.target.value && set({ from: v?.from || e.target.value, to: e.target.value })} /></label>${v && html`<button class="btn small" onClick=${() => { set(null); close(); }}>Clear</button>`}</div>`;
const DepPick = ({ item, value = [], set }) => {
  const [q, setQ] = useState('');
  const list = S.board.items.filter((i) => i.id !== item.id && i.name.toLowerCase().includes(q.toLowerCase())).slice(0, 60);
  return html`<input class="pop-search" placeholder="Find a task on this board" value=${q} onInput=${(e) => setQ(e.target.value)} /><div class="opts">${list.map((i) => html`<${Opt} key=${i.id} on=${value.includes(i.id)} onClick=${() => set(value.includes(i.id) ? value.filter((x) => x !== i.id) : [...value, i.id])}>${i.name}<//>`)}${!list.length && html`<p class="muted pad">No other tasks match.</p>`}</div>`;
};
const LongText = ({ v, set, close, edit }) => { const [t, setT] = useState(v || ''); return html`<div class="pad stack"><textarea rows="7" value=${t} readOnly=${!edit} onInput=${(e) => setT(e.target.value)} aria-label="Text"></textarea>${edit && html`<div class="actions"><button class="btn" onClick=${close}>Cancel</button><button class="btn primary" onClick=${() => { set(t); close(); }}>Save</button></div>`}</div>`; };
const LinkPick = ({ v, set, close }) => html`<form class="pad stack" onSubmit=${(e) => { e.preventDefault(); set({ url: e.target.url.value, text: e.target.text.value }); close(); }}><label class="field"><span>Web address</span><input name="url" defaultValue=${v?.url} placeholder="example.com" /></label><label class="field"><span>Text to show (optional)</span><input name="text" defaultValue=${v?.text} /></label><div class="actions">${v && html`<button type="button" class="btn" onClick=${() => { set(null); close(); }}>Remove</button>`}<button class="btn primary">Save</button></div></form>`;

export function FileList({ item, col, edit }) {
  const files = (S.board.filesBy[item.id] || []).filter((f) => !col || f.column_id === col.id);
  return html`<div class="files">${files.map((f) => html`<div class="file" key=${f.id}>${/\.(png|jpe?g|gif|webp)$/i.test(f.name) ? html`<img src=${`/api/files/${f.id}`} alt="" loading="lazy" />` : html`<span class="file-ext">${f.name.includes('.') ? f.name.split('.').pop().slice(0, 4) : 'file'}</span>`}<div class="grow"><a href=${`/api/files/${f.id}`} target="_blank" rel="noopener">${f.name}</a><small>${fmtSize(f.size)}, ${S.usersById[f.user_id]?.name || 'Someone'}, ${ago(f.created_at)}</small></div><a class="btn small" href=${`/api/files/${f.id}?download`}>Download</a>${edit && html`<button class="icon-btn" aria-label=${`Delete ${f.name}`} onClick=${async () => { if (await confirmBox('Delete this file?', `${f.name} will be removed for everyone. This can't be undone.`)) save('DELETE', `/files/${f.id}`); }}><${Icon} n="trash" /></button>`}</div>`)}
    ${edit && html`<label class="drop" onDragOver=${(e) => e.preventDefault()} onDrop=${(e) => { e.preventDefault(); upload(item.id, col?.id, e.dataTransfer.files); }}><input type="file" multiple onChange=${(e) => { upload(item.id, col?.id, [...e.target.files]); e.target.value = ''; }} /><${Icon} n="clip" /> Drop files here or choose them</label>`}${!files.length && !edit && html`<p class="muted">No files yet.</p>`}</div>`;
}

function Timer({ item, col, edit }) {
  const v = item.vals[col.id], [, tick] = useState(0);
  useEffect(() => { if (!v?.running) return; const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, [v?.running?.since]);
  const on = !!v?.running;
  const flip = (e) => { e.stopPropagation(); save('POST', `/items/${item.id}/timer`, { col: col.id, on: !on }, () => { const nv = on ? { total: Math.round(timeTotal(v)), running: null } : { total: v?.total || 0, running: { by: S.me.id, since: Date.now() } }; patchItem(item.id, { vals: { ...item.vals, [col.id]: nv } }); }); };
  const fix = (e) => pop(e, (close) => html`<form class="pad stack" onSubmit=${(ev) => { ev.preventDefault(); setVal(item, col, { total: (Number(ev.target.h.value) || 0) * 3600 + (Number(ev.target.m.value) || 0) * 60, running: v?.running }); close(); }}><div class="row"><label class="field"><span>Hours</span><input type="number" min="0" name="h" defaultValue=${Math.floor((v?.total || 0) / 3600)} /></label><label class="field"><span>Minutes</span><input type="number" min="0" max="59" name="m" defaultValue=${Math.floor(((v?.total || 0) % 3600) / 60)} /></label></div><button class="btn primary">Save time</button></form>`, { label: 'Correct the time' });
  return html`<span class="timer ${on ? 'on' : ''}">${edit && html`<button class="icon-btn" aria-label=${on ? 'Stop timer' : 'Start timer'} onClick=${flip}><${Icon} n=${on ? 'stop' : 'play'} s=${14} fill=${true} /></button>`}<button class="plain" disabled=${!edit} onClick=${fix}>${v ? fmtDuration(timeTotal(v)) : edit ? 'Start' : ''}</button></span>`;
}

export function show(col, item, b = S.board) {
  const v = item.vals[col.id], ctx = ctxOf(item, b);
  switch (col.type) {
    case 'status': return html`<${Chip} l=${col.settings.labels.find((l) => l.id === v)} />`;
    case 'tags': return html`<span class="tags">${(v || []).map((id) => html`<${Chip} key=${id} l=${col.settings.labels.find((l) => l.id === id)} />`)}</span>`;
    case 'people': return html`<${People} ids=${v} />`;
    case 'date': return v ? html`<span class=${v < today() && !isDone(item, b.columns) ? 'late' : ''}>${fmtDue(v)}</span>` : null;
    case 'timeline': { if (!v) return null; const t = today(), all = Math.max(1, (Date.parse(v.to) - Date.parse(v.from)) / 864e5 + 1), p = Math.max(0, Math.min(1, ((Date.parse(t) - Date.parse(v.from)) / 864e5 + 1) / all)), late = v.to < t && !isDone(item, b.columns); return html`<span class="range ${late ? 'late' : ''}" style=${{ '--p': p * 100 + '%' }}><span>${fmtDay(v.from)} to ${fmtDay(v.to)}</span></span>`; }
    case 'number': return html`<span class="num">${fmtNumber(v, col.settings)}</span>`;
    case 'formula': { const r = evalFormula(col, item, b.columns); return html`<span class="num ${String(r).startsWith('⚠') ? 'late' : ''}" title=${r}>${typeof r === 'number' ? fmtNumber(r) : r}</span>`; }
    case 'progress': { const p = Math.round(progressOf(item, b.columns, ctx.subitems) * 100); return html`<span class="progress"><i style=${{ width: p + '%' }} /></span><span class="num">${p}%</span>`; }
    case 'created': case 'updated': { const by = S.usersById[col.type === 'created' ? item.created_by : item.updated_by]; return html`<span class="row">${by && html`<${Avatar} u=${by} s=${20} />`}<span class="muted">${ago(col.type === 'created' ? item.created_at : item.updated_at)}</span></span>`; }
    case 'file': { const k = ctx.files.filter((f) => f.column_id === col.id); return k.length ? html`<span class="row"><${Icon} n="clip" s=${14} />${k.length === 1 ? k[0].name : plural(k.length, 'file')}</span>` : null; }
    case 'link': return v ? html`<a href=${v.url} target="_blank" rel="noopener noreferrer" onClick=${(e) => e.stopPropagation()}>${v.text || v.url.replace(/^https?:\/\/(www\.)?/, '')}</a>` : null;
    case 'dependency': { const l = (v || []).map((id) => b.byId[id]).filter(Boolean), wait = l.filter((i) => !isDone(i, b.columns)).length; return l.length ? html`<span class=${wait ? 'waiting' : 'muted'}>${wait ? `Waiting on ${wait === 1 ? l.find((i) => !isDone(i, b.columns)).name : plural(wait, 'task')}` : 'Clear to start'}</span>` : null; }
    case 'longtext': return v ? html`<span title=${v}>${v.split('\n')[0]}</span>` : null;
    default: return v ?? null;
  }
}

export function Cell({ item, col, edit, width }) {
  const [typing, setTyping] = useState(false), gone = useRef(false);
  const v = item.vals[col.id], set = (x) => setVal(S.board.byId[item.id] || item, col, x);
  const style = width ? { width: width + 'px' } : {};
  const fresh = () => (S.board.byId[item.id] || item).vals[col.id];
  if (col.type === 'time') return html`<div class="cell" style=${style}><${Timer} item=${item} col=${col} edit=${edit} /></div>`;
  if (col.type === 'checkbox') return html`<div class="cell mid" style=${style}><input type="checkbox" checked=${!!v} disabled=${!edit} aria-label=${`${col.title}: ${item.name}`} onChange=${(e) => set(e.target.checked)} /></div>`;
  if (col.type === 'rating') return html`<div class="cell stars" style=${style}>${[1, 2, 3, 4, 5].map((k) => html`<button disabled=${!edit} class=${k <= (v || 0) ? 'on' : ''} aria-label=${plural(k, 'star')} aria-pressed=${k === v} onClick=${() => set(k === v ? null : k)}><${Icon} n="star" s=${15} fill=${k <= (v || 0)} /></button>`)}</div>`;
  if (['formula', 'progress', 'created', 'updated'].includes(col.type)) return html`<div class="cell" style=${style}>${show(col, item)}</div>`;
  if (typing) {
    const done = (e) => { if (gone.current) return; gone.current = true; setTyping(false); if (e.target.value !== String(v ?? '')) set(e.target.value); };
    return html`<div class="cell editing" style=${style}><input autofocus ref=${(el) => el && !el.dataset.f && ((el.dataset.f = 1), el.focus(), el.select())} type=${INLINE[col.type]} inputmode=${col.type === 'number' ? 'decimal' : undefined} defaultValue=${v ?? ''} aria-label=${col.title} onBlur=${done} onKeyDown=${(e) => { if (e.key === 'Enter') done(e); if (e.key === 'Escape') { gone.current = true; setTyping(false); } }} /></div>`;
  }
  const open = (e) => {
    if (INLINE[col.type]) { if (edit) { gone.current = false; setTyping(true); } return; }
    if (!edit && !['file', 'longtext'].includes(col.type)) return;
    const o = { fit: true, label: col.title };
    if (col.type === 'status' || col.type === 'tags') pop(e, (close) => html`<${LabelPicker} col=${S.board.columns.find((c) => c.id === col.id) || col} value=${fresh()} multi=${col.type === 'tags'} set=${set} close=${close} />`, o);
    if (col.type === 'people') pop(e, () => html`<${PeoplePicker} value=${fresh()} set=${set} />`, { ...o, width: 240 });
    if (col.type === 'date') pop(e, (close) => html`<${DatePick} v=${fresh()} set=${set} close=${close} />`, o);
    if (col.type === 'timeline') pop(e, (close) => html`<${RangePick} v=${fresh()} set=${set} close=${close} />`, o);
    if (col.type === 'dependency') pop(e, () => html`<${DepPick} item=${item} value=${fresh()} set=${set} />`, { ...o, width: 280 });
    if (col.type === 'longtext') pop(e, (close) => html`<${LongText} v=${v} set=${set} close=${close} edit=${edit} />`, { ...o, width: 340 });
    if (col.type === 'link') pop(e, (close) => html`<${LinkPick} v=${v} set=${set} close=${close} />`, { ...o, width: 280 });
    if (col.type === 'file') modal(`${col.title}: ${item.name}`, () => html`<${FileList} item=${item} col=${col} edit=${edit} />`);
  };
  // The link inside a link cell must stay clickable, so that cell can't itself be a button.
  return html`<div class="cell ${edit ? 'can' : ''}" style=${style} role="button" tabindex=${edit || col.type === 'file' ? 0 : -1} aria-label=${`${col.title}, ${item.name}`} onClick=${open} onKeyDown=${(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); open(e); } }}>${show(col, item)}</div>`;
}

export function editLabels(col) {
  modal(`Labels in ${col.title}`, (close) => html`<${LabelEditor} col=${col} close=${close} />`);
}
function LabelEditor({ col, close }) {
  const [list, setList] = useState(() => col.settings.labels.map((l) => ({ ...l })));
  const up = (i, ch) => setList(list.map((l, j) => (j === i ? { ...l, ...ch } : l)));
  const swap = (i, j) => { const n = [...list]; [n[i], n[j]] = [n[j], n[i]]; setList(n); };
  return html`<form class="stack" onSubmit=${async (e) => { e.preventDefault(); if (await save('PATCH', `/boards/${col.board_id}/columns/${col.id}`, { settings: { labels: list } })) close(); }}>
    ${list.map((l, i) => html`<div class="row label-row" key=${l.id}><button type="button" class="swatch" aria-label=${`Colour of ${l.name || 'label'}`} style=${{ background: l.color }} onClick=${(e) => pop(e, (c2) => html`<${Colors} value=${l.color} set=${(c) => { up(i, { color: c }); c2(); }} />`)} /><input value=${l.name} maxlength="60" required aria-label="Label name" onInput=${(e) => up(i, { name: e.target.value })} />
      ${col.type === 'status' && html`<label class="check"><input type="checkbox" checked=${l.done} onChange=${(e) => up(i, { done: e.target.checked })} /> Counts as done</label>`}
      <button type="button" class="icon-btn" disabled=${!i} aria-label="Move up" onClick=${() => swap(i, i - 1)}><span class="flip"><${Icon} n="down" /></span></button><button type="button" class="icon-btn" aria-label=${`Remove ${l.name || 'label'}`} onClick=${() => setList(list.filter((_, j) => j !== i))}><${Icon} n="trash" /></button></div>`)}
    <button type="button" class="btn ghost start" onClick=${() => setList([...list, label('', COLORS[list.length % COLORS.length])])}><${Icon} n="plus" /> Add label</button>
    <div class="actions"><button type="button" class="btn" onClick=${close}>Cancel</button><button class="btn primary">Save labels</button></div></form>`;
}
export const Colors = ({ value, set }) => html`<div class="colors">${COLORS.map((c) => html`<button type="button" key=${c} class="swatch" aria-label=${`Colour ${c}`} aria-pressed=${c === value} style=${{ background: c }} onClick=${() => set(c)} />`)}</div>`;
