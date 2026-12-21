import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema.js';
import dotenv from 'dotenv';
import { runDatabaseMigrations } from './run-sql-migration.js';
dotenv.config();

function getSafeDbUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  const prefix = 'postgresql://';
  if (!url.startsWith(prefix)) return url;
  
  const withoutPrefix = url.slice(prefix.length);
  const lastAt = withoutPrefix.lastIndexOf('@');
  if (lastAt === -1) return url;
  
  const userPass = withoutPrefix.slice(0, lastAt);
  const hostPortDb = withoutPrefix.slice(lastAt);
  
  const colonIdx = userPass.indexOf(':');
  if (colonIdx === -1) return url;
  
  const user = userPass.slice(0, colonIdx);
  let pass = userPass.slice(colonIdx + 1);
  
  try {
    if (decodeURIComponent(pass) === pass) {
        pass = encodeURIComponent(pass);
    }
  } catch (e) {
      pass = encodeURIComponent(pass);
  }
  
  return `${prefix}${user}:${pass}${hostPortDb}`;
}

const { Pool } = pg;

const dbUrl = process.env.DATABASE_URL;
const isLocal = !dbUrl || dbUrl.includes('localhost') || dbUrl.includes('127.0.0.1');

export const pool = new Pool({
  connectionString: getSafeDbUrl(dbUrl),
  ssl: isLocal ? undefined : { rejectUnauthorized: false },
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 3000,
  query_timeout: 10000,
});

pool.on('error', (err, client) => {
  console.error('Unexpected error on idle client', err);
});

// Run non-blocking schema migration check on startup (skipped only in isolated test mode
// when DEVGENIE_SKIP_AUTO_MIGRATIONS=true so test fixtures never race with background DDL).
const skipAutoMigrations =
  process.env.NODE_ENV === 'test' && process.env.DEVGENIE_SKIP_AUTO_MIGRATIONS === 'true';
if (dbUrl && !skipAutoMigrations) {
  runDatabaseMigrations(pool).catch((err) => {
    console.warn('[DB] Automatic migration check failed:', err);
  });
}

export const db = drizzle(pool, { schema });

