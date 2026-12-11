import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.ts';

export const isSqlConfigured = Boolean(
  process.env['SQL_HOST'] &&
  process.env['SQL_DB_NAME'] &&
  process.env['SQL_USER']
);

declare global {
  var _postgresPool: Pool | undefined;
}

export const createPool = () => {
  if (!isSqlConfigured) return undefined;
  if (!global._postgresPool) {
    global._postgresPool = new Pool({
      host: process.env['SQL_HOST'],
      user: process.env['SQL_USER'],
      password: process.env['SQL_PASSWORD'],
      database: process.env['SQL_DB_NAME'],
      max: 10,
      connectionTimeoutMillis: 15000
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
  console.warn('[AI Studio] SQL database not configured — using in-memory store');
  const noOp = {
    findMany: async () => [],
    findFirst: async () => null,
    findUnique: async () => null,
    create: async (d: any) => d?.data ?? {},
    update: async (d: any) => d?.data ?? {},
    delete: async () => ({})
  };
  db = new Proxy({} as ReturnType<typeof drizzle<typeof schema>>, {
    get: (_, prop) =>
      prop === 'query'
        ? new Proxy({}, { get: () => noOp })
        : () => ({ from: async () => [] })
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
  durable: boolean;
  provider: 'postgresql' | 'memory';
}> {
  if (!isSqlConfigured) {
    return { configured: false, connected: false, durable: false, provider: 'memory' };
  }

  try {
    const pool = createPool();
    if (!pool) {
      return { configured: false, connected: false, durable: false, provider: 'memory' };
    }
    await pool.query('SELECT 1');
    return { configured: true, connected: true, durable: true, provider: 'postgresql' };
  } catch {
    return { configured: true, connected: false, durable: false, provider: 'postgresql' };
  }
}
