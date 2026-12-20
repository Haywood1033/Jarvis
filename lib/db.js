// lib/db.js — optional Postgres (Supabase / Neon / Prisma Postgres), same variables as the sibling
// apps. Without one, Jarvis still builds a brief but can't lock it, and says "unconfirmed".
const DB_VARS = ['DATABASE_URL', 'DATABASE_URL_POOLED', 'POSTGRES_URL', 'PRISMA_DATABASE_URL', 'POSTGRES_URL_NON_POOLING', 'SUPABASE_DB_URL'];
const dbVar = () => DB_VARS.find(k => process.env[k]) || null;
let pool = null, ensured = false;

function connectionString() {
  const raw = process.env[dbVar()];
  try { const u = new URL(raw); ['sslmode', 'sslrootcert', 'sslcert', 'sslkey', 'supa'].forEach(k => u.searchParams.delete(k)); return u.toString(); } catch { return raw; }
}

async function query(text, params) {
  if (!dbVar()) throw new Error('No database');
  if (!pool) {
    const { Pool } = require('pg');
    const off = (() => { try { return new URL(process.env[dbVar()]).searchParams.get('sslmode') === 'disable'; } catch { return false; } })();
    pool = new Pool({ connectionString: connectionString(), ssl: off ? false : { rejectUnauthorized: false }, max: 2, connectionTimeoutMillis: 8000 });
  }
  if (!ensured) {
    await pool.query(`CREATE TABLE IF NOT EXISTS jarvis_briefs (
      date      VARCHAR(10) PRIMARY KEY,
      brief     JSONB NOT NULL,
      saved_at  TIMESTAMPTZ DEFAULT NOW(),
      results   JSONB,
      graded_at TIMESTAMPTZ
    )`);
    ensured = true;
  }
  return pool.query(text, params);
}

module.exports = { query, hasDb: () => !!dbVar(), dbVar };
