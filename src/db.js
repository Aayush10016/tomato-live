import pg from 'pg';
const { Pool } = pg;
let pool;
export function db() {
  if (!pool) {
    if (!process.env.DATABASE_URL && !process.env.POSTGRES_URL) throw new Error('DATABASE_URL is required');
    pool = new Pool({ connectionString: process.env.DATABASE_URL || process.env.POSTGRES_URL, max: 8, idleTimeoutMillis: 10000, connectionTimeoutMillis: 10000 });
  }
  return pool;
}
export async function tx(work) {
  const client = await db().connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}
export const one = async (client, sql, params = []) => (await client.query(sql, params)).rows[0];
let ready;
export function init() {
  if (!ready) ready = tx(async c => {
    await c.query('SELECT pg_advisory_xact_lock(90146281)');
    await c.query(`
      CREATE TABLE IF NOT EXISTS actors(
        id uuid PRIMARY KEY, role text NOT NULL CHECK(role IN ('customer','restaurant','rider','admin')),
        capacity integer NOT NULL DEFAULT 0, active integer NOT NULL DEFAULT 0,
        reserved integer NOT NULL DEFAULT 0, lat double precision, lng double precision,
        CHECK(active >= 0 AND reserved >= 0 AND active + reserved <= capacity)
      );
      CREATE TABLE IF NOT EXISTS locations(
        rider_id uuid PRIMARY KEY REFERENCES actors(id), lat double precision NOT NULL,
        lng double precision NOT NULL, seen_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS locations_lat_lng ON locations(lat,lng);
      CREATE INDEX IF NOT EXISTS locations_seen ON locations(seen_at);
      CREATE TABLE IF NOT EXISTS orders(
        id uuid PRIMARY KEY, customer_id uuid NOT NULL REFERENCES actors(id),
        restaurant_id uuid NOT NULL REFERENCES actors(id), rider_id uuid REFERENCES actors(id),
        status text NOT NULL DEFAULT 'PLACED' CHECK(status IN ('PLACED','ACCEPTED','READY','PICKED_UP','DELIVERED','CANCELLED')),
        total numeric(14,2) NOT NULL CHECK(total > 0), paid boolean NOT NULL DEFAULT false,
        pickup_lat double precision NOT NULL, pickup_lng double precision NOT NULL,
        drop_lat double precision NOT NULL, drop_lng double precision NOT NULL,
        items jsonb NOT NULL DEFAULT '[]', idem_key text NOT NULL, request_hash text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
        ready_at timestamptz, UNIQUE(customer_id,idem_key)
      );
      CREATE INDEX IF NOT EXISTS orders_rider ON orders(rider_id,status);
      CREATE TABLE IF NOT EXISTS offers(
        id uuid PRIMARY KEY, order_id uuid NOT NULL REFERENCES orders(id), rider_id uuid NOT NULL REFERENCES actors(id),
        state text NOT NULL CHECK(state IN ('PENDING','ACCEPTED','EXPIRED','CANCELLED')),
        expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE UNIQUE INDEX IF NOT EXISTS one_pending_offer ON offers(order_id) WHERE state='PENDING';
      CREATE UNIQUE INDEX IF NOT EXISTS one_accepted_offer ON offers(order_id) WHERE state='ACCEPTED';
      CREATE INDEX IF NOT EXISTS offers_rider ON offers(rider_id,state,expires_at);
      CREATE TABLE IF NOT EXISTS dispatch_jobs(
        order_id uuid PRIMARY KEY REFERENCES orders(id), run_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS dispatch_due ON dispatch_jobs(run_at);
      CREATE TABLE IF NOT EXISTS payment_events(
        id text PRIMARY KEY, order_id uuid NOT NULL REFERENCES orders(id), received_at timestamptz DEFAULT now()
      );
    `);
  }).catch(e => { ready = undefined; throw e; });
  return ready;
}
