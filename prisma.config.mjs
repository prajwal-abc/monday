// Settings for the Prisma command line (creating and updating tables). The app itself connects in server/db.js.
import { defineConfig } from 'prisma/config';

try { process.loadEnvFile('.env'); } catch { /* no .env file: the host provides the settings */ }

/** Tables can't be changed through Supabase's port 6543. The same address on port 5432 allows it. */
function migrationUrl() {
  if (process.env.DIRECT_URL) return process.env.DIRECT_URL;
  const raw = process.env.DATABASE_URL;
  if (!raw) return undefined;
  const u = new URL(raw);
  if (u.hostname.endsWith('.pooler.supabase.com') && u.port === '6543') { u.port = '5432'; u.searchParams.delete('pgbouncer'); }
  return u.href;
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: migrationUrl() },
});
