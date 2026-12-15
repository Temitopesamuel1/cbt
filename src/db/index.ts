import fs from 'fs';
import path from 'path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.ts';

// A database is configured only when every credential required for an authenticated
// PostgreSQL connection is present. Missing passwords must never be mistaken for
// a usable durable database.
declare global {
  // Set by worker.ts before the database module is imported. The connection string
  // is supplied by Cloudflare Hyperdrive and is never stored in source control.
  var __HYPERDRIVE_CONNECTION_STRING: string | undefined;
  var __CLOUDFLARE_WORKERS__: boolean | undefined;
}

const hyperdriveConnectionString = globalThis.__HYPERDRIVE_CONNECTION_STRING;

export const isSqlConfigured = Boolean(
  hyperdriveConnectionString ||
  (
    process.env['SQL_HOST']?.trim() &&
    process.env['SQL_DB_NAME']?.trim() &&
    process.env['SQL_USER']?.trim() &&
    process.env['SQL_PASSWORD']
  )
);

interface ResolvedHostInfo {
  host: string;
  hostMode: 'unix_socket' | 'tcp';
  socketFound?: boolean;
  resolvedAlternateSocket?: boolean;
}

function resolveSqlHost(rawHost: string, port: number): ResolvedHostInfo {
  const host = rawHost.trim();
  if (!host.startsWith('/')) {
    return { host, hostMode: 'tcp' };
  }

  const socketFile = `.s.PGSQL.${port}`;
  const hasSocket = (dir: string) =>
    fs.existsSync(path.join(dir, socketFile)) || fs.existsSync(dir);

  if (hasSocket(host)) {
    return {
      host,
      hostMode: 'unix_socket',
      socketFound: fs.existsSync(path.join(host, socketFile)),
      resolvedAlternateSocket: false
    };
  }

  // Cloud Run mounts Cloud SQL sockets at /cloudsql/<instance>, while AI Studio dev uses /app/cloudsql/<instance>.
  let altHost = '';
  if (host.startsWith('/app/cloudsql/')) {
    altHost = `/cloudsql/${host.slice('/app/cloudsql/'.length)}`;
  } else if (host.startsWith('/cloudsql/')) {
    altHost = `/app/cloudsql/${host.slice('/cloudsql/'.length)}`;
  }

  if (altHost && hasSocket(altHost)) {
    return {
      host: altHost,
      hostMode: 'unix_socket',
      socketFound: fs.existsSync(path.join(altHost, socketFile)),
      resolvedAlternateSocket: true
    };
  }

  return {
    host,
    hostMode: 'unix_socket',
    socketFound: false,
    resolvedAlternateSocket: false
  };
}

function classifySqlError(err: unknown): { errorCode: string; errorCategory: string } {
  const rawCode = (err as { code?: unknown })?.code;
  const code = typeof rawCode === 'string' && rawCode.trim() ? rawCode.trim() : 'UNKNOWN';
  if (code === 'ENOENT') return { errorCode: code, errorCategory: 'unix_socket_missing' };
  if (code === 'ECONNREFUSED') return { errorCode: code, errorCategory: 'connection_refused' };
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return { errorCode: code, errorCategory: 'dns_not_found' };
  if (code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT') return { errorCode: code, errorCategory: 'timeout' };
  if (code === '28P01' || code === '28000') return { errorCode: code, errorCategory: 'auth_failed' };
  if (code === '3D000') return { errorCode: code, errorCategory: 'database_missing' };
  if (code.includes('CERT') || code.includes('TLS') || code.includes('SSL')) {
    return { errorCode: code, errorCategory: 'tls_certificate_error' };
  }
  const msg = err instanceof Error ? err.message.toLowerCase() : '';
  if (msg.includes('timeout')) return { errorCode: code, errorCategory: 'timeout' };
  if (msg.includes('certificate') || msg.includes('tls') || msg.includes('ssl')) {
    return { errorCode: code, errorCategory: 'tls_certificate_error' };
  }
  return { errorCode: code, errorCategory: 'connection_failed' };
}

declare global {
  var _postgresPool: Pool | undefined;
}

export const createPool = () => {
  if (!isSqlConfigured) return undefined;
  if (!global._postgresPool) {
    if (hyperdriveConnectionString) {
      // Hyperdrive owns upstream pooling/TLS. Keep a small per-isolate client pool
      // and use its generated connection string rather than exposing DB credentials.
      global._postgresPool = new Pool({
        connectionString: hyperdriveConnectionString,
        max: Number(process.env['SQL_POOL_MAX'] || 5),
        connectionTimeoutMillis: 15000,
        idleTimeoutMillis: 30000,
        keepAlive: true,
        application_name: 'honeysworld-school-cbt'
      });
      global._postgresPool.on('error', (err) => {
        console.error('Unexpected error on Hyperdrive SQL pool client:', err);
      });
      return global._postgresPool;
    }

    const port = Number(process.env['SQL_PORT'] || 5432);
    const resolved = resolveSqlHost(process.env['SQL_HOST'] || '', port);
    const host = resolved.host;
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

    const sanitizedUser = (process.env['SQL_USER'] || '').trim();
    // Supabase's PostgreSQL database is named "postgres". AI Studio-managed Cloud Run
    // can expose a locked SQL_DB_NAME value belonging to a previous Cloud SQL setup.
    // When the configured host is Supabase, use its canonical database name instead
    // of allowing that stale Cloud SQL value to break the connection.
    const configuredDatabase = (process.env['SQL_DB_NAME'] || '').trim();
    const sanitizedDatabase = isSupabaseHost ? 'postgres' : configuredDatabase;
    // Strip trailing CR/LF commonly introduced when piping secrets into Cloud Run Secret Manager.
    const sanitizedPassword = (process.env['SQL_PASSWORD'] || '').replace(/[\r\n]+$/, '');

    global._postgresPool = new Pool({
      host,
      user: sanitizedUser,
      password: sanitizedPassword,
      database: sanitizedDatabase,
      port,
      // Unix sockets & local internal proxies do not use TLS; public/Supabase hosts use TLS.
      ssl: sslConfig,
      max: Number(process.env['SQL_POOL_MAX'] || 5),
      connectionTimeoutMillis: 15000,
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
  console.warn('PostgreSQL is not configured; database operations will fail explicitly.');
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
  diagnostics?: {
    hostMode: 'unix_socket' | 'tcp';
    socketFound?: boolean;
    resolvedAlternateSocket?: boolean;
    errorCode?: string;
    errorCategory?: string;
  };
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

  const hyperdriveUrl = hyperdriveConnectionString ? new URL(hyperdriveConnectionString) : null;
  const port = Number(process.env['SQL_PORT'] || hyperdriveUrl?.port || 5432);
  const hostInfo = resolveSqlHost(process.env['SQL_HOST'] || hyperdriveUrl?.hostname || '', port);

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
      provider: 'postgresql',
      diagnostics: {
        hostMode: hostInfo.hostMode,
        ...(hostInfo.hostMode === 'unix_socket'
          ? {
              socketFound: hostInfo.socketFound,
              resolvedAlternateSocket: hostInfo.resolvedAlternateSocket
            }
          : {})
      }
    };
  } catch (err) {
    const classified = classifySqlError(err);
    console.error('Storage health check failed:', classified.errorCode, classified.errorCategory);
    return {
      configured: true,
      connected: false,
      schemaReady: false,
      durable: false,
      required,
      missingTables: [],
      provider: 'postgresql',
      diagnostics: {
        hostMode: hostInfo.hostMode,
        ...(hostInfo.hostMode === 'unix_socket'
          ? {
              socketFound: hostInfo.socketFound,
              resolvedAlternateSocket: hostInfo.resolvedAlternateSocket
            }
          : {}),
        errorCode: classified.errorCode,
        errorCategory: classified.errorCategory
      }
    };
  }
}
