import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.ts';

// A database is configured only when every credential required for an authenticated
// PostgreSQL connection is present. Missing passwords must never be mistaken for
// a usable durable database.
export const isSqlConfigured = Boolean(
  process.env['SQL_HOST']?.trim() &&
  process.env['SQL_DB_NAME']?.trim() &&
  process.env['SQL_USER']?.trim() &&
  process.env['SQL_PASSWORD']
);

declare global {
  var _postgresPool: Pool | undefined;
}

export const createPool = () => {
  if (!isSqlConfigured) return undefined;
  if (!global._postgresPool) {
    const host = (process.env['SQL_HOST'] || '').trim();
    const isUnixSocketHost = host.startsWith('/');
    const isLocalOrPrivateHost =
      isUnixSocketHost ||
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      !host.includes('.');
    const isSupabaseHost =
      host.endsWith('.pooler.supabase.com') || host.endsWith('.supabase.co');
    const tcpTlsConfig =
      process.env['SQL_SSL_REJECT_UNAUTHORIZED'] === 'true'
        ? { rejectUnauthorized: true }
        : isSupabaseHost
          ? { rejectUnauthorized: false }
          : { rejectUnauthorized: true };
    const sslConfig =
      process.env['SQL_SSL'] === 'false' || isUnixSocketHost
        ? false
        : process.env['SQL_SSL'] === 'true'
          ? tcpTlsConfig
          : isLocalOrPrivateHost
            ? false
            : tcpTlsConfig;

    global._postgresPool = new Pool({
      host,
      user: process.env['SQL_USER'],
      password: process.env['SQL_PASSWORD'],
      database: process.env['SQL_DB_NAME'],
      port: Number(process.env['SQL_PORT'] || 5432),
      // Unix sockets & local internal proxies do not use TLS; public/Supabase hosts use TLS.
      ssl: sslConfig,
      max: Number(process.env['SQL_POOL_MAX'] || 5),
      connectionTimeoutMillis: 10000,
      idleTimeoutMillis: 30000,
      keepAlive: true,
      application_name: 'honeysworld-school-cbt'
    });

    global._postgresPool.on('error', (err) => {
      console.error('Unexpected error on idle SQL pool client:', err);
    });
  }
  return global._postgresPool;
};

let db: ReturnType<typeof drizzle<typeof schema>>;
try {
  const pool = createPool();
  if (!pool) {
    throw new Error('SQL environment variables not configured');
  }
  db = drizzle(pool, { schema });
} catch {
  console.warn('[AI Studio] PostgreSQL is not configured; database operations will fail explicitly.');
  const unavailable = new Proxy(
    () => {
      throw new Error('PostgreSQL is not configured. This operation cannot be treated as saved or loaded.');
    },
    {
      get: () => unavailable,
      apply: () => {
        throw new Error('PostgreSQL is not configured. This operation cannot be treated as saved or loaded.');
      }
    }
  );
  db = new Proxy({} as ReturnType<typeof drizzle<typeof schema>>, {
    get: () => unavailable
  });
}

export { db };


/**
 * Read-only storage health check. Never exposes connection strings or credentials.
 * A configured-but-unreachable database is not treated as durable storage.
 */
export async function getStorageHealth(): Promise<{
  configured: boolean;
  connected: boolean;
  schemaReady: boolean;
  durable: boolean;
  required: boolean;
  missingTables: string[];
  provider: 'postgresql' | 'memory';
}> {
  // Production must never silently operate on the in-memory compatibility store.
  const required = process.env.REQUIRE_DURABLE_STORAGE !== 'false';
  if (!isSqlConfigured) {
    return {
      configured: false,
      connected: false,
      schemaReady: false,
      durable: false,
      required,
      missingTables: ['users', 'ca_records', 'term_reports', 'portal_entities', 'exam_questions', 'exam_attempts'],
      provider: 'memory'
    };
  }

  try {
    const pool = createPool();
    if (!pool) {
      return {
        configured: false,
        connected: false,
        schemaReady: false,
        durable: false,
        required,
        missingTables: ['database connection'],
        provider: 'memory'
      };
    }

    const result = await pool.query(`
      SELECT
        to_regclass('public.users') IS NOT NULL AS users,
        to_regclass('public.ca_records') IS NOT NULL AS ca_records,
        to_regclass('public.term_reports') IS NOT NULL AS term_reports,
        to_regclass('public.portal_entities') IS NOT NULL AS portal_entities,
        to_regclass('public.exam_questions') IS NOT NULL AS exam_questions,
        to_regclass('public.exam_attempts') IS NOT NULL AS exam_attempts
    `);
    const row = result.rows[0] || {};
    const missingTables = ['users', 'ca_records', 'term_reports', 'portal_entities', 'exam_questions', 'exam_attempts']
      .filter(table => row[table] !== true);
    const schemaReady = missingTables.length === 0;

    return {
      configured: true,
      connected: true,
      schemaReady,
      durable: schemaReady,
      required,
      missingTables,
      provider: 'postgresql'
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const code = (err as { code?: string })?.code || '';
    console.error('Storage health check failed:', code, msg);
    return {
      configured: true,
      connected: false,
      schemaReady: false,
      durable: false,
      required,
      missingTables: [],
      provider: 'postgresql'
    };
  }
}
