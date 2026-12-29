// Rules used by both the server and the browser: column types, value checks,
// formulas and board templates.

export const COLORS = ['#2E9E6B', '#E0A100', '#D64545', '#3C7DD9', '#8A5BD1', '#E07A2F', '#1B9AAA', '#C2498B', '#6B8E23', '#7A6A58', '#5B6B7A', '#9AA5A0'];

export const COLUMN_TYPES = {
  status: { name: 'Status', width: 150, hint: 'Coloured labels such as Working on it or Done' },
  people: { name: 'People', width: 130, hint: 'Assign one or more teammates' },
  date: { name: 'Date', width: 130, hint: 'A due date or any single day' },
  timeline: { name: 'Timeline', width: 180, hint: 'A start and end date' },
  text: { name: 'Text', width: 180, hint: 'A short line of text' },
  longtext: { name: 'Long text', width: 220, hint: 'Notes over several lines' },
  number: { name: 'Number', width: 120, hint: 'Budgets, hours, quantities' },
  tags: { name: 'Tags', width: 180, hint: 'Pick several labels' },
  checkbox: { name: 'Checkbox', width: 100, hint: 'A simple tick' },
  rating: { name: 'Rating', width: 130, hint: 'One to five stars' },
  file: { name: 'Files', width: 150, hint: 'Attach files to a task' },
  link: { name: 'Link', width: 180, hint: 'A web address' },
  email: { name: 'Email', width: 190, hint: 'An email address' },
  phone: { name: 'Phone', width: 150, hint: 'A phone number' },
  time: { name: 'Time tracking', width: 150, hint: 'Start and stop a timer' },
  dependency: { name: 'Depends on', width: 180, hint: 'Tasks that must finish first' },
  formula: { name: 'Formula', width: 140, hint: 'Calculate from other columns' },
  progress: { name: 'Progress', width: 140, hint: 'Share of statuses and subtasks done' },
  created: { name: 'Created', width: 170, hint: 'Who added it and when' },
  updated: { name: 'Last updated', width: 170, hint: 'Who changed it last and when' },
};
export const COMPUTED = new Set(['formula', 'progress', 'created', 'updated', 'file']);

const lid = () => Math.random().toString(36).slice(2, 10);
export const label = (name, color, done = false) => ({ id: lid(), name, color, done });

export function defaultSettings(type) {
  if (type === 'status') return { labels: [label('Working on it', '#E0A100'), label('Stuck', '#D64545'), label('Done', '#2E9E6B', true)] };
  if (type === 'tags') return { labels: [] };
  if (type === 'number') return { unit: '', unitAt: 'before', summary: 'sum' };
  if (type === 'formula') return { formula: '' };
  return {};
}

export const isDay = (s) => typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s) && !Number.isNaN(Date.parse(s + 'T12:00:00Z')) && new Date(s + 'T12:00:00Z').toISOString().slice(0, 10) === s;
export const toDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const today = () => toDay(new Date());
export const addDays = (day, n) => { const d = new Date(day + 'T12:00:00'); d.setDate(d.getDate() + n); return toDay(d); };
export const dayDiff = (a, b) => Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / 864e5);

const str = (v, max) => String(v ?? '').slice(0, max);

/** Returns a clean value, null for empty, or throws an Error with a message for the user. */
export function normalizeValue(col, v, { users = null, itemIds = null } = {}) {
  if (v === null || v === undefined || v === '') return null;
  const labels = col.settings?.labels || [];
  switch (col.type) {
    case 'status':
      if (!labels.some((l) => l.id === v)) throw new Error(`That label no longer exists in ${col.title}.`);
      return v;
    case 'tags': {
      const ids = [...new Set([].concat(v))].filter((id) => labels.some((l) => l.id === id));
      return ids.length ? ids : null;
    }
    case 'people': {
      const ids = [...new Set([].concat(v))].filter((id) => typeof id === 'string' && (!users || users.has(id)));
      return ids.length ? ids : null;
    }
    case 'dependency': {
      const ids = [...new Set([].concat(v))].filter((id) => typeof id === 'string' && (!itemIds || itemIds.has(id)));
      return ids.length ? ids : null;
    }
    case 'date':
      if (!isDay(v)) throw new Error('Enter a valid date.');
      return v;
    case 'timeline': {
      const from = v.from || v.to, to = v.to || v.from;
      if (!from && !to) return null;
      if (!isDay(from) || !isDay(to)) throw new Error('Enter valid start and end dates.');
      return from <= to ? { from, to } : { from: to, to: from };
    }
    case 'number': {
      const n = typeof v === 'number' ? v : Number(String(v).replace(/[^\d.eE+-]/g, ''));
      if (!Number.isFinite(n) || !/\d/.test(String(v))) throw new Error('Enter a number.');
      return n;
    }
    case 'checkbox': return v ? true : null;
    case 'rating': { const n = Math.round(Number(v)); return n >= 1 && n <= 5 ? n : null; }
    case 'link': {
      const o = typeof v === 'string' ? { url: v } : v;
      let url = str(o.url, 2000).trim();
      if (!url) return null;
      if (!/^[a-z][a-z\d+.-]*:/i.test(url)) url = 'https://' + url;
      if (!/^(https?|mailto):/i.test(url)) throw new Error('Links must start with http or https.');
      return { url, text: str(o.text, 200) };
    }
    case 'email': {
      const s = str(v, 254).trim();
      if (s && !/^[^\s@]+@[^\s@]+$/.test(s)) throw new Error('Enter a valid email address.');
      return s || null;
    }
    case 'text': case 'phone': return str(v, 1000).trim() || null;
    case 'longtext': return str(v, 20000).trim() || null;
    case 'time': {
      const total = Math.max(0, Math.round(Number(v.total) || 0));
      const running = v.running?.since ? { by: str(v.running.by, 40), since: Number(v.running.since) } : null;
      return total || running ? { total, running } : null;
    }
    default: throw new Error(`${col.title} is calculated and can't be edited.`);
  }
}

export const doneLabels = (columns) => {
  const col = columns.find((c) => c.type === 'status' && c.settings.labels.some((l) => l.done));
  return col ? { col, ids: new Set(col.settings.labels.filter((l) => l.done).map((l) => l.id)) } : null;
};
export function isDone(item, columns) {
  const d = doneLabels(columns);
  return !!d && d.ids.has(item.vals[d.col.id]);
}
/** The day an item is due: the first date column with a value, else the end of its timeline. */
export function dueDay(item, columns) {
  for (const c of columns) if (c.type === 'date' && item.vals[c.id]) return item.vals[c.id];
  for (const c of columns) if (c.type === 'timeline' && item.vals[c.id]) return item.vals[c.id].to;
  return null;
}
export function progressOf(item, columns, subitems = []) {
  const cols = columns.filter((c) => c.type === 'status' && c.settings.labels.some((l) => l.done));
  if (subitems.length) return subitems.filter((s) => isDone(s, columns)).length / subitems.length;
  if (!cols.length) return 0;
  return cols.filter((c) => c.settings.labels.find((l) => l.id === item.vals[c.id])?.done).length / cols.length;
}

export const fmtDuration = (sec) => {
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
  return h ? `${h}h ${String(m).padStart(2, '0')}m` : m ? `${m}m` : `${Math.floor(sec)}s`;
};
export const timeTotal = (v, now = Date.now()) => (v ? v.total + (v.running ? Math.max(0, (now - v.running.since) / 1000) : 0) : 0);

export function fmtNumber(n, settings = {}) {
  if (n === null || n === undefined || n === '') return '';
  const s = Number(n).toLocaleString(undefined, { maximumFractionDigits: 2 });
  if (!settings.unit) return s;
  return settings.unitAt === 'after' ? `${s} ${settings.unit}` : `${settings.unit}${s}`;
}

/** Plain text of a cell, for search, export and the activity log. */
export function displayValue(col, item, { users = {}, items = {}, columns = [], subitems = [], files = [] } = {}) {
  const v = item.vals[col.id];
  const labels = col.settings?.labels || [];
  switch (col.type) {
    case 'formula': { const r = evalFormula(col, item, columns); return typeof r === 'number' ? fmtNumber(r) : String(r ?? ''); }
    case 'progress': return Math.round(progressOf(item, columns, subitems) * 100) + '%';
    case 'created': return `${users[item.created_by]?.name || 'Form or automation'}, ${toDay(new Date(item.created_at))}`;
    case 'updated': return `${users[item.updated_by]?.name || 'Automation'}, ${toDay(new Date(item.updated_at))}`;
    case 'file': return files.filter((f) => f.column_id === col.id).map((f) => f.name).join(', ');
  }
  if (v === null || v === undefined) return '';
  switch (col.type) {
    case 'status': return labels.find((l) => l.id === v)?.name || '';
    case 'tags': return v.map((id) => labels.find((l) => l.id === id)?.name).filter(Boolean).join(', ');
    case 'people': return v.map((id) => users[id]?.name).filter(Boolean).join(', ');
    case 'dependency': return v.map((id) => items[id]?.name).filter(Boolean).join(', ');
    case 'timeline': return `${v.from} to ${v.to}`;
    case 'checkbox': return v ? 'Yes' : '';
    case 'link': return v.url;
    case 'time': return fmtDuration(timeTotal(v));
    default: return String(v);
  }
}

// ---------- Formulas ----------
// {Column} references, + - * / %, comparisons, & to join text, and a few functions.
const FUNCS = {
  IF: (c, a, b = '') => (c ? a : b),
  SUM: (...a) => a.reduce((x, y) => x + num(y), 0),
  AVERAGE: (...a) => a.reduce((x, y) => x + num(y), 0) / (a.length || 1),
  MIN: (...a) => Math.min(...a.map(num)), MAX: (...a) => Math.max(...a.map(num)),
  ROUND: (n, d = 0) => { const p = 10 ** num(d); return Math.round(num(n) * p) / p; },
  ABS: (n) => Math.abs(num(n)),
  DAYS: (a, b) => (isDay(a) && isDay(b) ? dayDiff(b, a) : 0),
  TODAY: () => today(),
  CONCAT: (...a) => a.join(''),
  AND: (...a) => a.every(Boolean), OR: (...a) => a.some(Boolean), NOT: (a) => !a,
};
const num = (v) => (typeof v === 'number' ? v : Number(v) || 0);

export function compileFormula(src) {
  const toks = [];
  const re = /\s*(?:(\d+(?:\.\d+)?)|"([^"]*)"|\{([^}]+)\}|([A-Za-z]+)|(<=|>=|<>|!=|[-+*/%()<>=,&]))/y;
  let at = 0;
  const end = src.trimEnd().length;
  while (at < end) {
    re.lastIndex = at;
    const m = re.exec(src);
    if (!m) throw new Error(`Unexpected "${src.slice(at).trim()[0]}"`);
    at = re.lastIndex;
    if (m[1] !== undefined) toks.push({ t: 'n', v: Number(m[1]) });
    else if (m[2] !== undefined) toks.push({ t: 's', v: m[2] });
    else if (m[3] !== undefined) toks.push({ t: 'c', v: m[3].trim() });
    else if (m[4] !== undefined) toks.push({ t: 'f', v: m[4].toUpperCase() });
    else toks.push({ t: 'o', v: m[5] });
  }
  let i = 0;
  const op = (...vs) => (toks[i]?.t === 'o' && vs.includes(toks[i].v) ? toks[i++].v : null);
  const need = (v) => { if (!op(v)) throw new Error(`Missing "${v}"`); };
  const bin = (next, ops, apply) => () => {
    let l = next(), o;
    while ((o = op(...ops))) { const a = l, b = next(), k = o; l = (g) => apply(k, a(g), b(g)); }
    return l;
  };
  const atom = () => {
    if (op('-')) { const a = atom(); return (g) => -num(a(g)); }
    if (op('(')) { const e = expr(); need(')'); return e; }
    const k = toks[i++];
    if (!k) throw new Error('The formula is incomplete');
    if (k.t === 'n' || k.t === 's') return () => k.v;
    if (k.t === 'c') return (g) => g(k.v);
    if (k.t === 'f') {
      if (k.v === 'TRUE' || k.v === 'FALSE') return () => k.v === 'TRUE';
      const fn = Object.hasOwn(FUNCS, k.v) ? FUNCS[k.v] : null;
      if (!fn) throw new Error(`Unknown function ${k.v}`);
      need('(');
      const args = [];
      if (!op(')')) { do args.push(expr()); while (op(',')); need(')'); }
      return (g) => fn(...args.map((a) => a(g)));
    }
    throw new Error(`Unexpected "${k.v}"`);
  };
  const mul = bin(atom, ['*', '/', '%'], (o, a, b) => (o === '*' ? num(a) * num(b) : num(b) === 0 ? 0 : o === '/' ? num(a) / num(b) : num(a) % num(b)));
  const add = bin(mul, ['+', '-', '&'], (o, a, b) => (o === '&' ? `${a}${b}` : o === '+' ? num(a) + num(b) : num(a) - num(b)));
  const expr = bin(add, ['=', '<>', '!=', '<', '>', '<=', '>='], (o, a, b) => {
    const [x, y] = typeof a === 'number' || typeof b === 'number' ? [num(a), num(b)] : [String(a), String(b)];
    return o === '=' ? x === y : o === '<>' || o === '!=' ? x !== y : o === '<' ? x < y : o === '>' ? x > y : o === '<=' ? x <= y : x >= y;
  });
  const out = expr();
  if (i < toks.length) throw new Error(`Unexpected "${toks[i].v}"`);
  return out;
}
const compiled = new Map();
export function evalFormula(col, item, columns, depth = 0) {
  const src = col.settings?.formula;
  if (!src) return '';
  try {
    if (depth > 5) throw new Error('Formula refers to itself');
    if (!compiled.has(src)) compiled.set(src, compileFormula(src));
    const r = compiled.get(src)((title) => {
      if (title.toLowerCase() === 'name') return item.name;
      const c = columns.find((x) => x.title.toLowerCase() === title.toLowerCase());
      if (!c) throw new Error(`No column called ${title}`);
      const v = item.vals[c.id];
      if (c.type === 'formula') return evalFormula(c, item, columns, depth + 1);
      if (c.type === 'number' || c.type === 'rating') return v ?? 0;
      if (c.type === 'time') return timeTotal(v) / 3600;
      if (c.type === 'checkbox') return !!v;
      if (c.type === 'timeline') return v ? dayDiff(v.from, v.to) + 1 : 0;
      return displayValue(c, item, { columns });
    });
    return typeof r === 'number' ? Math.round(r * 1e6) / 1e6 : r === true ? 'Yes' : r === false ? 'No' : r;
  } catch (e) { return '⚠ ' + e.message; }
}

// ---------- Filtering and sorting (table, kanban, calendar and dashboards share these) ----------
export function matchFilter(f, item, columns, ctx) {
  const c = f.col === 'name' ? null : columns.find((x) => x.id === f.col);
  if (f.col !== 'name' && !c) return true;
  const v = c ? item.vals[c.id] : item.name;
  const text = c ? displayValue(c, item, ctx) : item.name;
  if (f.op === 'empty') return text === '';
  if (f.op === 'filled') return text !== '';
  if (f.val === '' || f.val === undefined || f.val === null || (Array.isArray(f.val) && !f.val.length)) return true;
  if (c && ['status', 'tags', 'people'].includes(c.type)) {
    const hit = [].concat(v ?? []).some((x) => [].concat(f.val).includes(x));
    return f.op === 'not' ? !hit : hit;
  }
  if (c && (c.type === 'date' || c.type === 'timeline')) {
    const d = c.type === 'date' ? v : v?.to;
    if (!d) return false;
    const t = today();
    if (f.op === 'range') return f.val === 'overdue' ? d < t && !isDone(item, columns) : f.val === 'today' ? d === t : f.val === 'week' ? d >= t && d <= addDays(t, 7) : f.val === 'month' ? d >= t && d <= addDays(t, 30) : true;
    return f.op === 'before' ? d < f.val : f.op === 'after' ? d > f.val : d === f.val;
  }
  if (f.op === 'gt' || f.op === 'lt') { const n = c?.type === 'formula' ? num(evalFormula(c, item, columns)) : num(v); return f.op === 'gt' ? n > num(f.val) : n < num(f.val); }
  const hit = text.toLowerCase().includes(String(f.val).toLowerCase());
  return f.op === 'not' ? !hit : hit;
}
export function sortItems(items, sort, columns, ctx) {
  if (!sort?.length) return items;
  const key = (item, id) => {
    if (id === 'name') return item.name.toLowerCase();
    const c = columns.find((x) => x.id === id);
    if (!c) return null;
    const v = item.vals[id];
    if (c.type === 'status') { const i = c.settings.labels.findIndex((l) => l.id === v); return i < 0 ? null : i; }
    if (c.type === 'timeline') return v?.from ?? null;
    if (c.type === 'time') return v ? timeTotal(v) : null;
    if (c.type === 'progress') return progressOf(item, columns, ctx?.subsOf?.(item.id));
    if (c.type === 'created') return item.created_at;
    if (c.type === 'updated') return item.updated_at;
    if (c.type === 'formula') return evalFormula(c, item, columns);
    if (['number', 'rating', 'date'].includes(c.type)) return v ?? null;
    if (c.type === 'checkbox') return v ? 1 : 0;
    return displayValue(c, item, ctx).toLowerCase() || null;
  };
  return [...items].sort((a, b) => {
    for (const s of sort) {
      const x = key(a, s.col), y = key(b, s.col);
      if (x === y) continue;
      if (x === null) return 1;
      if (y === null) return -1;
      return (x < y ? -1 : 1) * (s.dir === 'desc' ? -1 : 1);
    }
    return 0;
  });
}

// ---------- Templates ----------
const L = (...a) => a.map(([n, c, d]) => label(n, c, !!d));
const WORK = () => L(['Not started', '#9AA5A0'], ['Working on it', '#E0A100'], ['Stuck', '#D64545'], ['Done', '#2E9E6B', 1]);
const PRIORITY = () => L(['High', '#D64545'], ['Medium', '#E07A2F'], ['Low', '#3C7DD9']);

/** Each template returns columns by key, groups, and items as [group, name, {key: value}]. Dates are days from today. */
export const TEMPLATES = {
  blank: { name: 'Blank board', about: 'Status, owner and due date. Add the rest yourself.', make: () => ({
    columns: { owner: ['people', 'Owner'], status: ['status', 'Status', { labels: WORK() }], due: ['date', 'Due date'] },
    groups: ['To do', 'Completed'], items: [] }) },
  creative: { name: 'Creative projects', about: 'Briefs, design rounds, approvals and files for a studio.', make: () => ({
    columns: { owner: ['people', 'Designer'], status: ['status', 'Stage', { labels: L(['Brief', '#9AA5A0'], ['Designing', '#3C7DD9'], ['Client review', '#8A5BD1'], ['Changes', '#E07A2F'], ['Approved', '#2E9E6B', 1]) }], priority: ['status', 'Priority', { labels: PRIORITY() }], due: ['date', 'Due date'], plan: ['timeline', 'Schedule'], hours: ['number', 'Hours', { unit: 'h', unitAt: 'after', summary: 'sum' }], art: ['file', 'Artwork'] },
    groups: ['This month', 'Next month', 'Delivered'],
    items: [[0, 'Packaging for tea range', { status: 'Designing', priority: 'High', due: 4, plan: [-3, 4], hours: 18 }], [0, 'Restaurant menu refresh', { status: 'Client review', priority: 'Medium', due: 1, plan: [-6, 1], hours: 9 }], [0, 'Trade show banner', { status: 'Changes', priority: 'High', due: -1, plan: [-8, -1], hours: 6 }], [1, 'Brand guidelines, second edition', { status: 'Brief', priority: 'Medium', due: 24, plan: [10, 24], hours: 30 }], [1, 'Social templates', { status: 'Brief', priority: 'Low', due: 30, plan: [20, 30], hours: 12 }], [2, 'Business cards', { status: 'Approved', priority: 'Low', due: -9, plan: [-14, -9], hours: 4 }]],
    automation: 'done' }) },
  project: { name: 'Project plan', about: 'Tasks with a schedule, dependencies and progress.', make: () => ({
    columns: { owner: ['people', 'Owner'], status: ['status', 'Status', { labels: WORK() }], plan: ['timeline', 'Schedule'], deps: ['dependency', 'Depends on'], priority: ['status', 'Priority', { labels: PRIORITY() }], progress: ['progress', 'Progress'] },
    groups: ['Planning', 'Execution', 'Launch'],
    items: [[0, 'Agree scope', { status: 'Done', plan: [-6, -3] }], [0, 'Set budget', { status: 'Working on it', plan: [-2, 1] }], [1, 'First draft', { status: 'Not started', plan: [2, 9] }], [2, 'Go live', { status: 'Not started', plan: [14, 15] }]] }) },
  clients: { name: 'Clients and deals', about: 'Contacts, deal stage, value and forecast.', make: () => ({
    columns: { owner: ['people', 'Owner'], stage: ['status', 'Stage', { labels: L(['Lead', '#9AA5A0'], ['Proposal sent', '#3C7DD9'], ['Negotiation', '#E0A100'], ['Won', '#2E9E6B', 1], ['Lost', '#D64545']) }], email: ['email', 'Email'], phone: ['phone', 'Phone'], value: ['number', 'Value', { unit: '', unitAt: 'before', summary: 'sum' }], chance: ['number', 'Chance %', { unit: '%', unitAt: 'after', summary: 'avg' }], forecast: ['formula', 'Forecast', { formula: '{Value} * {Chance %} / 100' }], next: ['date', 'Next contact'] },
    groups: ['Active deals', 'Closed'], items: [] }) },
  content: { name: 'Content calendar', about: 'Posts by channel and publish date.', make: () => ({
    columns: { owner: ['people', 'Writer'], status: ['status', 'Status', { labels: L(['Idea', '#9AA5A0'], ['Writing', '#3C7DD9'], ['Editing', '#E0A100'], ['Scheduled', '#8A5BD1'], ['Published', '#2E9E6B', 1]) }], channel: ['tags', 'Channel', { labels: L(['Instagram', '#C2498B'], ['LinkedIn', '#3C7DD9'], ['Blog', '#6B8E23'], ['Email', '#E07A2F']) }], due: ['date', 'Publish date'], link: ['link', 'Link'] },
    groups: ['Planned', 'Published'], items: [] }) },
  requests: { name: 'Requests and issues', about: 'Collect requests with a public form and work through them.', make: () => ({
    columns: { owner: ['people', 'Assigned to'], status: ['status', 'Status', { labels: L(['New', '#3C7DD9'], ['In progress', '#E0A100'], ['Waiting', '#8A5BD1'], ['Resolved', '#2E9E6B', 1]) }], priority: ['status', 'Priority', { labels: PRIORITY() }], email: ['email', 'Requester email'], details: ['longtext', 'Details'], created: ['created', 'Created'] },
    groups: ['Open', 'Resolved'], items: [], form: true }) },
};

export const TRIGGERS = {
  item_created: 'a task is created',
  status_changed: 'a status changes',
  person_assigned: 'someone is assigned',
  column_changed: 'a column changes',
  item_moved: 'a task moves to a group',
  date_arrives: 'a date arrives',
};
export const ACTIONS = {
  notify: 'notify someone',
  set_status: 'change a status',
  move_group: 'move the task to a group',
  assign: 'assign someone',
  set_date: 'set a date',
  create_subitem: 'add a subtask',
  create_item: 'create another task',
  archive: 'archive the task',
};
