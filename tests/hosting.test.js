// What has to hold on Vercel and Supabase in particular.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, client, wait } from './server.js';

const ZONE = 'Pacific/Kiritimati'; // UTC+14, so its date differs from UTC for most of the day
const dayIn = (timeZone, plus = 0) => new Intl.DateTimeFormat('en-CA', { timeZone }).format(Date.now() + plus * 864e5);
let app, admin, maya, board, data;
const me = { name: 'Asha Rao', email: 'asha@example.com', password: 'password-1' };
const post = (url, body, ip, cookie = '') => fetch(app.base + '/api' + url, { method: 'POST', headers: { 'X-Worktable': '1', 'Content-Type': 'application/json', 'x-real-ip': ip, cookie }, body: JSON.stringify(body) });
const load = async () => (data = await admin.get(`/boards/${board}`));
const col = (type) => data.columns.find((c) => c.type === type);

before(async () => { app = await start({ VERCEL: '1', VERCEL_PROJECT_PRODUCTION_URL: 'worktable-x.vercel.app', SETUP_CODE: 'a+b/c=', APP_TIMEZONE: ZONE }); admin = client(app.base); maya = client(app.base); });
after(() => app?.stop());

test('setup needs the code, links use the Vercel address, and cookies are secure', async () => {
  assert.equal((await post('/auth/setup', me, '9.9.9.9')).status, 403);
  const ok = await post('/auth/setup', { ...me, code: 'a+b/c=', samples: true }, '9.9.9.9');
  assert.equal(ok.status, 200);
  board = (await ok.json()).board;
  assert.match(ok.headers.get('set-cookie'), /; Secure/);
  admin.cookie = ok.headers.get('set-cookie').split(';')[0];
  const [inv] = await admin.post('/invites', { emails: 'maya@example.com', role: 'member' });
  assert.match(inv.link, /^https:\/\/worktable-x\.vercel\.app\/invite\//);
  await maya.post(`/invite/${inv.link.split('/').pop()}`, { name: 'Maya', password: 'password-2' });
  await load();
});
test('one visitor guessing passwords is stopped, and nobody else is locked out', async () => {
  let last; for (let i = 0; i < 11; i++) last = (await post('/auth/login', { email: me.email, password: 'wrong-password' }, '8.8.8.8')).status;
  assert.equal(last, 429);
  assert.equal((await post('/auth/login', me, '7.7.7.7')).status, 200);
});
test('pages, scripts and app addresses are served, and unknown files are not', async () => {
  for (const p of ['/', `/board/${board}`, '/reset/abc_def-123']) { const r = await fetch(app.base + p); assert.equal(r.status, 200, p); assert.match(await r.text(), /<div id="app">/); assert.match(r.headers.get('content-security-policy'), /default-src 'self'/); }
  for (const p of ['/js/app.js', '/vendor/preact.js', '/vendor/hooks.js', '/vendor/htm.js']) { const r = await fetch(app.base + p); assert.equal(r.status, 200, p); assert.match(r.headers.get('content-type'), /javascript/); }
  assert.ok(!/from\s*["']preact["']/.test(await (await fetch(app.base + '/vendor/hooks.js')).text()));
  assert.equal((await fetch(app.base + '/js/nope.js')).status, 404); assert.equal((await fetch(app.base + '/api/nope', { headers: { cookie: admin.cookie } })).status, 404);
});
test('large files arrive in pieces and come back whole', async () => {
  const it = data.items[0].id, bytes = Buffer.alloc(9_000_000); for (let i = 0; i < bytes.length; i += 4) bytes.writeUInt32LE((i * 2654435761) >>> 0, i);
  let id = '';
  for (let at = 0; at < bytes.length; at += 4e6) { const r = await admin.raw('POST', `/api/items/${it}/files?name=big.bin${id && `&upload=${id}`}${at + 4e6 < bytes.length ? '&more' : ''}`, bytes.subarray(at, at + 4e6)); const d = await r.json(); assert.equal(r.status, 200, JSON.stringify(d)); id = d.upload || d.id; }
  assert.ok(Buffer.from(await (await maya.raw('GET', `/api/files/${id}`)).arrayBuffer()).equals(bytes));
  const part = await (await admin.raw('POST', `/api/items/${it}/files?name=a.txt&more`, 'abc')).json();
  assert.equal((await maya.raw('POST', `/api/items/${it}/files?name=a.txt&upload=${part.upload}`, 'def')).status, 404); // someone else's upload
  await admin.del(`/files/${id}`); assert.equal((await app.sql('SELECT count(*)::int n FROM file_chunks WHERE file_id=$1', [id]))[0].n, 0);
});
test('empty files work', async () => { const r = await admin.raw('POST', `/api/items/${data.items[0].id}/files?name=empty.txt`, ''); const { id } = await r.json(); assert.equal(await (await admin.raw('GET', `/api/files/${id}`)).text(), ''); });
test('changes made at the same moment are all kept', async () => {
  const it = await admin.post(`/boards/${board}/items`, { name: 'Busy' }), num = [];
  for (let i = 0; i < 8; i++) num.push(await admin.post(`/boards/${board}/columns`, { type: 'number', title: `N${i}` }));
  await Promise.all(num.map((c, i) => (i % 2 ? admin : maya).patch(`/items/${it.id}`, { vals: { [c.id]: i + 1 } })));
  await load(); const vals = data.items.find((x) => x.id === it.id).vals;
  assert.deepEqual(num.map((c) => vals[c.id]), [1, 2, 3, 4, 5, 6, 7, 8]);
});
test('live updates stay private', async () => {
  const w = (await admin.get('/boot')).workspaces[0].id, { cursor } = await maya.get('/boot');
  const { id } = await admin.post('/boards', { name: 'Secret', workspace: w, privacy: 'private' }); await admin.post(`/boards/${id}/items`, { name: 'x' });
  assert.ok(!JSON.stringify(await maya.get(`/changes?since=${cursor}`)).includes(id)); assert.ok((await admin.get(`/changes?since=${cursor}`)).boards.includes(id));
  await client(app.base).get('/changes?since=0', 401);
});
test('a failed change leaves nothing behind', async () => {
  const it = await admin.post(`/boards/${board}/items`, { name: 'Before' }), { cursor } = await admin.get('/boot');
  await admin.patch(`/items/${it.id}`, { name: 'After', vals: { nosuchcolumn: 1 } }, 404);
  await load(); assert.equal(data.items.find((x) => x.id === it.id).name, 'Before'); assert.deepEqual((await admin.get(`/changes?since=${cursor}`)).boards, []);
});
test('imports of 5,000 rows finish quickly', async () => {
  const t = Date.now(), r = await admin.post(`/boards/${board}/import`, { headers: ['Task', 'Note'], rows: Array.from({ length: 5000 }, (_, i) => [`Row ${i}`, `n ${i}`]) });
  assert.equal(r.added, 5000); assert.ok(Date.now() - t < 20000, `${Date.now() - t} ms`);
  await load(); const rows = data.items.filter((x) => /^Row \d/.test(x.name)); assert.equal(rows.length, 5000); assert.equal(rows[4999].name, 'Row 4999');
});
test('the scheduled job needs its secret, sends each reminder once, and uses the chosen time zone', async () => {
  const uid = (await maya.get('/boot')).me.id, b = await admin.post('/boards', { name: 'Dates', workspace: (await admin.get('/boot')).workspaces[0].id });
  const who = await admin.post(`/boards/${b.id}/columns`, { type: 'people', title: 'Who' }), due = data.board && (await admin.post(`/boards/${b.id}/columns`, { type: 'date', title: 'When' }));
  await admin.post(`/boards/${b.id}/items`, { name: 'Zoned', vals: { [who.id]: [uid], [due.id]: dayIn(ZONE, 1) } });
  assert.equal((await fetch(app.base + '/api/cron')).status, 401);
  for (let i = 0; i < 2; i++) assert.equal((await fetch(app.base + '/api/cron', { headers: { authorization: 'Bearer cron-secret' } })).status, 200);
  const got = await wait(async () => { const n = (await maya.get('/notifications')).filter((x) => /"Zoned" is due/.test(x.text)); return n.length && n; }, 'reminder');
  assert.equal(got.length, 1); assert.match(got[0].text, /due tomorrow/);
});
test("Supabase's public API can't read any table", async () => {
  const open = await app.sql("SELECT relname FROM pg_class WHERE relkind='r' AND relnamespace='public'::regnamespace AND NOT relrowsecurity"); assert.deepEqual(open, []);
});
test('zero characters are dropped rather than failing', async () => { const it = await admin.post(`/boards/${board}/items`, { name: 'a\0b' }); assert.equal(it.name, 'ab'); });
