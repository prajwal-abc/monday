import nodemailer from 'nodemailer';
import { config } from './config.js';
import { getSetting, run, after } from './db.js';

export const appName = async () => await getSetting('appName') || 'Worktable';
export const baseUrl = async () => config.appUrl || await getSetting('appUrl') || config.hostUrl || `http://localhost:${config.port}`;
export const smtp = async () => config.smtp || await getSetting('smtp');

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function transport(s) {
  return nodemailer.createTransport({ host: s.host, port: s.port, secure: s.port === 465, requireTLS: s.port === 587, auth: s.user ? { user: s.user, pass: s.pass } : undefined, connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 30000 });
}

/** Sends now and reports what happened. Never throws. The log keeps no message text, since some mails carry private links. */
export async function deliver({ to, subject, lines, button }) {
  const s = await smtp();
  let status = 'not set up', error = null;
  if (s?.host) {
    const html = `<div style="font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;font-size:16px;line-height:1.5;color:#17211e;max-width:520px;margin:0 auto;padding:24px">
<p style="font-weight:700;color:#14574a;margin:0 0 20px">${esc(await appName())}</p>${lines.map((l) => `<p style="margin:0 0 14px">${esc(l)}</p>`).join('')}
${button ? `<p style="margin:24px 0"><a href="${esc(button.url)}" style="background:#14574a;color:#fff;text-decoration:none;padding:11px 18px;border-radius:7px;font-weight:600;display:inline-block">${esc(button.text)}</a></p><p style="font-size:13px;color:#5b6b66;word-break:break-all">${esc(button.url)}</p>` : ''}</div>`;
    const text = [...lines, ...(button ? [`${button.text}: ${button.url}`] : [])].join('\n\n');
    try {
      await transport(s).sendMail({ from: s.from.includes('<') ? s.from : { name: await appName(), address: s.from }, to, subject, html, text });
      status = 'sent';
    } catch (e) { status = 'failed'; error = e.message; }
  }
  await run('INSERT INTO emails(to_addr,subject,status,error,created_at) VALUES(?,?,?,?,?)', to, subject, status, error, Date.now());
  return { status, error };
}
/** Sends in the background once the current change is saved. */
export const sendLater = (mail) => after(async () => await deliver(mail));
