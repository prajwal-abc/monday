import { S, html, modal, save, toast, plural } from './lib.js';
import { displayValue } from './shared.js';
import { ctxOf } from './lib.js';

export function parseCsv(text) {
  text = text.replace(/^\uFEFF/, '');
  const head = text.split(/\r?\n/, 1)[0], sep = [',', ';', '\t'].map((s) => [head.split(s).length, s]).sort((a, b) => b[0] - a[0])[0][1];
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"' && !cur) q = true;
    else if (c === sep) { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; }
    else cur += c;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim()));
}
export function importCsv(b) {
  modal('Import from a CSV file', (close) => html`<p class="muted">The first row should hold column names. Columns with matching names are filled in, and any others are added as text. A "Group" column sorts tasks into groups. In Excel, save your sheet as CSV first.</p><label class="drop"><input type="file" accept=".csv,text/csv,.tsv,.txt" onChange=${async (e) => {
    const f = e.target.files[0]; if (!f) return;
    const rows = parseCsv(await f.text()); e.target.value = '';
    if (rows.length < 2) return toast('That file has no rows to import.', { error: true });
    const r = await save('POST', `/boards/${b.board.id}/import`, { headers: rows[0], rows: rows.slice(1) });
    if (r) { close(); toast(`${plural(r.added, 'task')} imported${r.skipped ? `, ${plural(r.skipped, 'row')} without a name skipped` : ''}`); }
  }} />Choose a CSV file</label>`, { small: true });
}
export function exportCsv(b) {
  // A leading = + - or @ would run as a formula in a spreadsheet, so those cells get a quote mark first.
  const q = (v) => { let s = String(v ?? ''); if (/^[=+\-@\t]/.test(s) && !/^-?[\d.,]+%?$/.test(s)) s = "'" + s; return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s; };
  const out = [['Name', 'Group', 'Subtask of', ...b.columns.map((c) => c.title)]];
  for (const g of b.groups) for (const i of b.items.filter((x) => x.group_id === g.id && !x.parent_id)) for (const x of [i, ...(b.subs[i.id] || [])]) out.push([x.name, g.title, x.parent_id ? i.name : '', ...b.columns.map((c) => (c.type === 'number' ? x.vals[c.id] ?? '' : displayValue(c, x, ctxOf(x, b))))]);
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\uFEFF' + out.map((r) => r.map(q).join(',')).join('\r\n')], { type: 'text/csv' })); a.download = `${b.board.name.replace(/[^\w -]+/g, '')}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
