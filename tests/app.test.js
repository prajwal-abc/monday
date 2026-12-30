import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { start, client, wait } from './server.js';
import { evalFormula } from '../public/js/shared.js';
let app, smtp, smtpPort, mails = [], admin, maya, guest, viewer, anon;
let main, board;
const load = async (c = admin, id = main) => (board = await c.get(`/boards/${id}`));
const col = (t) => board.columns.find((c) => c.title === t), lab = (t, n) => col(t).settings.labels.find((l) => l.name === n).id, item = (n) => board.items.find((i) => i.name === n);
const tokenIn = (m, kind) => new RegExp(`/${kind}/([\\w-]{20,})`).exec(m.replace(/=\r\n/g, ''))[1];

before(async () => {
  smtp = net.createServer((s) => { let data = false, buf = ''; s.on('error', () => {}); s.write('220 test\r\n'); s.on('data', (d) => { buf += d; for (;;) { if (data) { const e = buf.indexOf('\r\n.\r\n'); if (e < 0) return; mails.push(buf.slice(0, e)); buf = buf.slice(e + 5); data = false; s.write('250 ok\r\n'); continue; } const e = buf.indexOf('\r\n'); if (e < 0) return; const l = buf.slice(0, e); buf = buf.slice(e + 2); if (/^DATA/i.test(l)) { data = true; s.write('354 go\r\n'); } else if (/^QUIT/i.test(l)) s.end('221 bye\r\n'); else s.write('250 ok\r\n'); } }); });
  await new Promise((ok) => smtp.listen(0, '127.0.0.1', ok)); smtpPort = smtp.address().port;
  app = await start();
  [admin, maya, guest, viewer, anon] = Array.from({ length: 5 }, () => client(app.base));
});
after(async () => { smtp?.close(); await app?.stop(); });

test('first account is the admin and setup closes afterwards', async () => {
  assert.equal((await anon.get('/boot')).setup, true);
  main = (await admin.post('/auth/setup', { name: 'Asha Rao', email: 'asha@example.com', password: 'password-1', team: 'Studio', samples: true })).board;
  await anon.post('/auth/setup', { name: 'X', email: 'x@example.com', password: 'password-1' }, 403);
  assert.equal((await admin.get('/boot')).me.role, 'admin');
  await anon.get(`/boards/${main}`, 401);
});
test('requests without the app header are refused', async () => { const r = await fetch(`${app.base}/api/boards/${main}`, { method: 'DELETE', headers: { cookie: admin.cookie } }); assert.equal(r.status, 403); });
test('invitations give a link without email, and are sent once email is set up', async () => {
  const [a] = await admin.post('/invites', { emails: 'maya@example.com', role: 'member' });
  assert.equal(a.status, 'not set up');
  await admin.patch('/settings', { smtp: { host: '127.0.0.1', port: smtpPort, user: '', from: 'work@example.com' } });
  const inv = (await admin.get('/invites'))[0];
  assert.equal((await admin.post(`/invites/${inv.id}/resend`)).status, 'sent');
  const token = tokenIn(mails.at(-1), 'invite');
  await anon.get(`/invite/${a.link.split('/').pop()}`, 404); // the first link was replaced
  assert.equal((await anon.get(`/invite/${token}`)).email, 'maya@example.com');
  await maya.post(`/invite/${token}`, { name: 'Maya Shah', password: 'password-2' });
  assert.equal((await maya.get('/boot')).me.role, 'member');
  await anon.post(`/invite/${token}`, { name: 'Again', password: 'password-3' }, 404);
  await admin.post('/invites', { emails: 'not-an-email' }, 400);
  await maya.post('/invites', { emails: 'boss@example.com', role: 'admin' }, 403);
  await maya.get('/settings', 403);
});
test('assigning someone notifies and emails them', async () => {
  await load(); mails = [];
  const id = (await maya.get('/boot')).me.id;
  await admin.patch(`/items/${item('Social templates').id}`, { vals: { [col('Designer').id]: [id] } });
  assert.match((await maya.get('/notifications'))[0].text, /Asha Rao assigned you to "Social templates"/);
  await wait(() => mails.length, 'assignment email'); assert.match(mails[0], /To: maya@example.com/);
  assert.deepEqual((await maya.get('/my-work')).map((i) => i.name), ['Social templates']);
});
test('values are checked before saving', async () => {
  const it = item('Social templates'); const set = (t, v, s) => admin.patch(`/items/${it.id}`, { vals: { [col(t).id]: v } }, s);
  await set('Due date', '2026-02-31', 400); await set('Hours', 'lots', 400); await set('Stage', 'nope', 400);
  await set('Hours', '1,250.5'); await load(); assert.equal(item('Social templates').vals[col('Hours').id], 1250.5);
  await admin.patch(`/items/${it.id}`, { vals: { unknowncol1: 1 } }, 404);
});
test('the ready-made automation moves finished work', async () => {
  await admin.patch(`/items/${item('Trade show banner').id}`, { vals: { [col('Stage').id]: lab('Stage', 'Approved') } });
  await load(); assert.equal(item('Trade show banner').group_id, board.groups.find((g) => g.title === 'Delivered').id); assert.equal(board.automations[0].runs, 1);
});
test('automations that trigger each other stop', async () => {
  const p = col('Priority').id, hi = lab('Priority', 'High'), lo = lab('Priority', 'Low');
  for (const [a, b] of [[hi, lo], [lo, hi]]) await admin.post(`/boards/${main}/automations`, { trigger: { type: 'status_changed', col: p, to: a }, actions: [{ type: 'set_status', col: p, label: b }] });
  await admin.patch(`/items/${item('Restaurant menu refresh').id}`, { vals: { [p]: hi } });
  await load(); for (const a of board.automations.slice(1)) await admin.del(`/automations/${a.id}`);
  await admin.post(`/boards/${main}/automations`, { trigger: { type: 'status_changed', col: 'zzz' }, actions: [] }, 400);
});
test('subtasks, moving, duplicating, deleting and restoring', async () => {
  const p = item('Packaging for tea range'), s = await admin.post(`/boards/${main}/items`, { name: 'Dieline', parent: p.id });
  await admin.post(`/boards/${main}/items`, { name: 'Too deep', parent: s.id }, 400);
  await admin.patch(`/items/${p.id}`, { group: board.groups[1].id, before: item('Social templates').id });
  await load(); assert.equal(item('Dieline').group_id, board.groups[1].id);
  const names = board.items.filter((i) => i.group_id === board.groups[1].id && !i.parent_id).map((i) => i.name); assert.ok(names.indexOf(p.name) === names.indexOf('Social templates') - 1);
  await admin.post('/items/bulk', { ids: [p.id], action: 'duplicate' }); await load(); assert.equal(board.items.filter((i) => i.name === 'Dieline').length, 2);
  await admin.post('/items/bulk', { ids: [p.id], action: 'delete' }); await load(); assert.equal(item(p.name), undefined); assert.equal(board.items.filter((i) => i.name === 'Dieline').length, 1);
  await admin.post('/items/restore', { ids: [p.id] }); await load(); assert.ok(item(p.name)); assert.equal(board.items.filter((i) => i.name === 'Dieline').length, 2);
});
test('updates, mentions and likes', async () => {
  const it = item('Social templates'), me = (await maya.get('/boot')).me; mails = [];
  await admin.post(`/items/${it.id}/updates`, { body: 'Hi @Maya Shah, please look', mentions: [me.id] });
  assert.match((await maya.get('/notifications'))[0].text, /mentioned you/); await wait(() => mails.length, 'mention email');
  const u = (await maya.get(`/items/${it.id}`)).updates[0]; await maya.post(`/updates/${u.id}/like`); await maya.patch(`/updates/${u.id}`, { body: 'changed' }, 403); await maya.del(`/updates/${u.id}`, 403);
  await maya.post(`/items/${it.id}/updates`, { body: 'Looks good', parent: u.id }); assert.match((await admin.get('/notifications'))[0].text, /Maya Shah posted/);
});
test('files upload, download and stay private', async () => {
  const it = item('Social templates'), up = await admin.raw('POST', `/api/items/${it.id}/files?name=${encodeURIComponent('../../evil.svg')}`, '<svg onload="alert(1)"/>'); const { id } = await up.json();
  const r = await maya.raw('GET', `/api/files/${id}`); assert.equal(await r.text(), '<svg onload="alert(1)"/>'); assert.match(r.headers.get('content-disposition'), /^attachment; .*evil\.svg$/); assert.equal(r.headers.get('content-type'), 'application/octet-stream');
  assert.equal((await anon.raw('GET', `/api/files/${id}`)).status, 401); await admin.del(`/files/${id}`); await admin.get(`/files/${id}`, 404);
});
test('private boards, guests and viewers', async () => {
  const w = (await admin.get('/boot')).workspaces[0].id, { id: secret } = await admin.post('/boards', { name: 'Salaries', workspace: w, privacy: 'private' });
  await maya.get(`/boards/${secret}`, 404); assert.ok(!(await maya.get('/boot')).boards.some((b) => b.id === secret)); await maya.post(`/boards/${secret}/items`, { name: 'x' }, 404);
  const [t] = [(await admin.post(`/boards/${secret}/items`, { name: 'Hidden plan' }))]; await maya.get(`/items/${t.id}`, 404); await maya.post('/items/bulk', { ids: [t.id], action: 'delete' }, 404); await maya.post('/items/restore', { ids: [t.id] }, 404);
  assert.equal((await maya.get('/search?q=Hidden')).items.length, 0);
  const [g] = await admin.post('/invites', { emails: ['guest@example.com'], role: 'guest', board: main }); await guest.post(`/invite/${g.link.split('/').pop()}`, { name: 'Client', password: 'password-4' });
  const gb = await guest.get('/boot'); assert.deepEqual(gb.boards.map((b) => b.id), [main]); assert.ok(gb.users.every((u) => u.email === undefined)); await guest.get('/dashboards/abc', 403); await guest.post('/boards', { name: 'x', workspace: w }, 403);
  const [v] = await admin.post('/invites', { emails: ['view@example.com'], role: 'viewer' }); await viewer.post(`/invite/${v.link.split('/').pop()}`, { name: 'Viewer', password: 'password-5' });
  const it = item('Social templates'); await viewer.patch(`/items/${it.id}`, { name: 'x' }, 403); await viewer.del(`/boards/${main}`, 403); await viewer.post(`/items/${it.id}/updates`, { body: 'Nice' }); await maya.del(`/boards/${main}`, 403);
  await maya.patch(`/boards/${main}`, { privacy: 'private' }, 403);
});
test('columns: formulas follow renames, used labels are protected', async () => {
  const f = await admin.post(`/boards/${main}/columns`, { type: 'formula', title: 'Cost', settings: { formula: '{Hours} * 100' } }); await admin.patch(`/boards/${main}/columns/${col('Hours').id}`, { title: 'Studio hours' });
  await load(); assert.equal(col('Cost').settings.formula, '{Studio hours} * 100'); assert.equal(evalFormula(col('Cost'), item('Business cards'), board.columns), 400);
  await admin.patch(`/boards/${main}/columns/${f.id}`, { settings: { formula: '{Hours} *' } }, 400); await admin.patch(`/items/${item('Business cards').id}`, { vals: { [f.id]: 5 } }, 400);
  await admin.patch(`/boards/${main}/columns/${col('Stage').id}`, { settings: { labels: [{ name: 'Only', color: '#2E9E6B' }] } }, 400);
});
test('board copies are independent', async () => {
  const { id } = await admin.post(`/boards/${main}/duplicate`, { items: true }); await load(admin, id); assert.ok(item('Dieline')); assert.ok(board.columns.some((c) => c.id === board.automations[0].trigger.col));
  await admin.patch(`/items/${item('Social templates').id}`, { name: 'Changed in copy' }); await admin.del(`/boards/${id}`); assert.ok((await admin.get('/trash')).boards.some((b) => b.id === id)); await admin.del(`/trash/board/${id}`); await load(); assert.ok(item('Social templates'));
});
test('import matches columns, adds labels and groups', async () => {
  const r = await admin.post(`/boards/${main}/import`, { headers: ['Task', 'Group', 'Stage', 'Due date', 'Designer', 'Client'], rows: [['Imported A', 'Archive 2025', 'On hold', '2026-03-04', 'maya@example.com', 'Acme'], ['', '', '', '', '', 'no name']] }); assert.deepEqual([r.added, r.skipped], [1, 1]);
  await load(); const i = item('Imported A'); assert.equal(i.vals[col('Stage').id], lab('Stage', 'On hold')); assert.equal(i.vals[col('Due date').id], '2026-03-04'); assert.equal(i.vals[col('Client').id], 'Acme'); assert.equal(i.vals[col('Designer').id].length, 1);
});
test('public form creates tasks and can be closed', async () => {
  const w = (await admin.get('/boot')).workspaces[0].id, { id } = await admin.post('/boards', { name: 'Requests', workspace: w, template: 'requests' }); await load(admin, id);
  const v = await admin.post(`/boards/${id}/views`, { type: 'form', name: 'Form', config: { open: true, title: 'Ask us', fields: [{ id: col('Requester email').id, required: true }] } }); await load(admin, id); const t = board.views.find((x) => x.id === v.id).form_token;
  await anon.post(`/form/${t}`, { name: 'Logo please', vals: {} }, 400); await anon.post(`/form/${t}`, { name: 'Logo please', vals: { [col('Requester email').id]: 'c@example.com', [col('Details').id]: 'not asked' } });
  await load(admin, id); const i = item('Logo please'); assert.equal(i.vals[col('Status').id], lab('Status', 'New')); assert.equal(i.vals[col('Details').id], undefined); await admin.patch(`/views/${v.id}`, { config: { open: false } }); await anon.get(`/form/${t}`, 404); await load();
});
test('timer, dashboards, search and live updates', async () => {
  const c = await admin.post(`/boards/${main}/columns`, { type: 'time' }), it = item('Social templates'); await admin.post(`/items/${it.id}/timer`, { col: c.id, on: true }); await admin.post(`/items/${it.id}/timer`, { col: c.id, on: false });
  const d = await admin.post('/dashboards', { name: 'Overview', widgets: [{ id: 'a', type: 'number' }] }); assert.equal((await maya.get(`/dashboards/${d.id}`)).widgets.length, 1); assert.ok((await admin.get('/search?q=social')).items.length);
  const { cursor } = await maya.get('/boot'); await admin.patch(`/items/${it.id}`, { name: 'Social templates v2' });
  const news = await maya.get(`/changes?since=${cursor}`); assert.deepEqual(news.boards, [main]); assert.ok(news.cursor > cursor); assert.deepEqual((await maya.get(`/changes?since=${news.cursor}`)).boards, []);
});
test('password reset, disabled accounts and the last admin', async () => {
  mails = []; await anon.post('/auth/forgot', { email: 'maya@example.com' }); await wait(() => mails.length, 'reset email'); const t = tokenIn(mails[0], 'reset'); await anon.post('/auth/reset', { token: t, password: 'password-9' }); await maya.get('/my-work', 401); await anon.post('/auth/reset', { token: t, password: 'password-9' }, 400);
  await maya.post('/auth/login', { email: 'maya@example.com', password: 'password-2' }, 401); await maya.post('/auth/login', { email: 'MAYA@example.com', password: 'password-9' });
  const { me, users } = await admin.get('/boot'), m = users.find((u) => u.name === 'Maya Shah'); await admin.patch(`/users/${me.id}`, { role: 'member' }, 400); await maya.patch(`/users/${m.id}`, { role: 'admin' }, 403);
  await admin.patch(`/users/${m.id}`, { status: 'disabled' }); await maya.get('/my-work', 401); await maya.post('/auth/login', { email: 'maya@example.com', password: 'password-9' }, 401);
  for (let i = 0; i < 9; i++) await client(app.base).post('/auth/login', { email: 'asha@example.com', password: 'wrong' }, 401); await client(app.base).post('/auth/login', { email: 'asha@example.com', password: 'wrong' }, 401); await client(app.base).post('/auth/login', { email: 'asha@example.com', password: 'password-1' }, 429);
});
test('saved email password is never shown or sent to a different server', async () => {
  await admin.patch('/settings', { smtp: { host: 'mail.example.com', port: 587, user: 'u', pass: 'hidden-value', from: 'w@example.com' } }); assert.ok(!JSON.stringify(await admin.get('/settings')).includes('hidden-value')); assert.equal((await admin.get('/settings')).smtp.hasPass, true);
  await admin.patch('/settings', { smtp: { host: 'other.example.com', port: 587, user: 'u', pass: '', from: 'w@example.com' } }); assert.equal((await admin.get('/settings')).smtp.hasPass, false);
});
