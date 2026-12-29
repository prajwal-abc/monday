import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
try { process.loadEnvFile(path.join(root, '.env')); } catch { /* no .env file: defaults apply */ }

const e = process.env;
const port = Number(e.PORT) || 4300;
export const config = {
  port,
  host: e.HOST || '127.0.0.1',
  dataDir: path.resolve(root, e.DATA_DIR || 'data'),
  appUrl: (e.APP_URL || '').replace(/\/+$/, ''),
  hostUrl: (e.RENDER_EXTERNAL_URL || '').replace(/\/+$/, ''), // set by Render: used until an address is chosen
  setupCode: e.SETUP_CODE || '',
  trustProxy: e.TRUST_PROXY === '1',
  ipHeader: (e.CLIENT_IP_HEADER || '').toLowerCase(),
  maxUpload: (Number(e.MAX_UPLOAD_MB) || 50) * 1024 * 1024,
  smtp: e.SMTP_HOST ? { host: e.SMTP_HOST, port: Number(e.SMTP_PORT) || 587, user: e.SMTP_USER || '', pass: e.SMTP_PASS || '', from: e.SMTP_FROM || e.SMTP_USER || '' } : null,
};
