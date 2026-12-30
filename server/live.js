// Live updates. Changes are noted in the events table, and open browsers ask every few seconds what is new.
import { all, one, addEvent } from './db.js';

/** @param {{type: string, id?: string}} msg @param {string} [userId] only this person hears about it */
export const push = (msg, userId = null) => addEvent({ type: msg.type, board_id: msg.id ?? null, user_id: userId });
export const latestEvent = async () => (await one('SELECT coalesce(max(id),0) id FROM events')).id;
/** Everything after an id that is meant for this person. The caller checks board access. */
export const eventsSince = (id, userId) => all('SELECT id,type,board_id FROM events WHERE id>? AND (user_id IS NULL OR user_id=?) ORDER BY id LIMIT 1000', id, userId);
/** People whose browser has been in touch in the last two minutes. */
export const online = async () => (await all("SELECT id FROM users WHERE status='active' AND last_seen>?", Date.now() - 120000)).map((u) => u.id);
