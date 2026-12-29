// Live updates to open browsers, over server-sent events.
import { after } from './db.js';
const clients = new Set();
export function connect(res, userId) {
  const c = { res, userId };
  clients.add(c);
  res.write('retry: 3000\n\n: hello\n\n');
  res.on('close', () => clients.delete(c));
}
export const online = () => [...new Set([...clients].map((c) => c.userId))];
/** @param {object} msg @param {(userId: string) => boolean} allow */
export function push(msg, allow = () => true) {
  after(() => { for (const c of clients) if (allow(c.userId)) c.res.write(`data: ${JSON.stringify(msg)}\n\n`); });
}
export const kick = (userId) => { for (const c of clients) if (c.userId === userId) c.res.end(); };
setInterval(() => { for (const c of clients) c.res.write(': ping\n\n'); }, 25000).unref();
