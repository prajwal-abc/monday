const e = process.env;
// Due dates and reminders follow this zone. Vercel's servers run on UTC and don't let you set TZ yourself.
if (e.APP_TIMEZONE) e.TZ = e.APP_TIMEZONE;

const https = (host) => (host ? `https://${host}` : '');
export const config = {
  databaseUrl: e.DATABASE_URL || '',
  port: Number(e.PORT) || 4300,
  appUrl: (e.APP_URL || '').replace(/\/+$/, ''),
  hostUrl: https(e.VERCEL_PROJECT_PRODUCTION_URL || e.VERCEL_URL), // set by Vercel: used until an address is chosen
  onVercel: !!e.VERCEL,
  setupCode: e.SETUP_CODE || '',
  cronSecret: e.CRON_SECRET || '',
  trustProxy: e.TRUST_PROXY === '1',
  maxUpload: (Number(e.MAX_UPLOAD_MB) || 25) * 1024 * 1024,
  smtp: e.SMTP_HOST ? { host: e.SMTP_HOST, port: Number(e.SMTP_PORT) || 587, user: e.SMTP_USER || '', pass: e.SMTP_PASS || '', from: e.SMTP_FROM || e.SMTP_USER || '' } : null,
};
