// Teszt-segéd: friss adatbázis a Supabase-utánzattal + a schema.sql-lel,
// és egy rpc() hívó, ami úgy hívja a függvényeket, ahogy a Supabase (PostgREST) teszi:
// tranzakció, szerep (anon / authenticated), JWT-állítások a beállításokban.
import pg from 'pg';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const root = fileURLToPath(new URL('..', import.meta.url));
export const PG = {
  host: process.env.PGHOST || '/tmp',
  port: Number(process.env.PGPORT || 55432),
  user: process.env.PGUSER || 'postgres',
};

export async function freshDb() {
  const name = 'tk_' + randomUUID().replace(/-/g, '').slice(0, 12);
  const admin = new pg.Client({ ...PG, database: 'postgres' });
  await admin.connect();
  await admin.query(`create database ${name}`);
  await admin.end();
  const pool = new pg.Pool({ ...PG, database: name, max: 4 });
  pool.on('error', () => {});
  await pool.query(readFileSync(root + 'tests/supabase_stub.sql', 'utf8'));
  await pool.query(readFileSync(root + 'supabase/schema.sql', 'utf8'));
  const drop = async () => {
    await pool.end();
    const a = new pg.Client({ ...PG, database: 'postgres' });
    a.on('error', () => {});
    await a.connect();
    await a.query(`drop database if exists ${name} with (force)`).catch(() => {});
    await a.end().catch(() => {});
  };
  return { pool, name, drop };
}

export async function newUser(pool) {
  const id = randomUUID();
  await pool.query('insert into auth.users(id) values ($1)', [id]);
  return id;
}

// rpc(pool, { role: 'anon' } | { role: 'authenticated', uid }, 'fn', { p_x: 1 })
export async function rpc(pool, who, fn, args = {}) {
  if (!/^[a-z_]+$/.test(fn)) throw new Error('bad fn');
  const keys = Object.keys(args);
  keys.forEach((k) => { if (!/^[a-z_]+$/.test(k)) throw new Error('bad arg'); });
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query(`set local role ${who.role === 'authenticated' ? 'authenticated' : 'anon'}`);
    const claims = who.role === 'authenticated' ? { sub: who.uid, role: 'authenticated' } : { role: 'anon' };
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)]);
    const sql = `select to_jsonb(public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')})) as r`;
    const res = await c.query(sql, keys.map((k) => args[k]));
    await c.query('commit');
    return res.rows[0].r;
  } catch (e) {
    await c.query('rollback').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

// Közvetlen SQL egy szerepként (a „közvetlen táblaelérés tiltva” ellenőrzéséhez)
export async function asRole(pool, role, sql) {
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query(`set local role ${role}`);
    return await c.query(sql);
  } finally {
    await c.query('rollback').catch(() => {});
    c.release();
  }
}
