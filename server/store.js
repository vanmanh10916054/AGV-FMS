import bcrypt from 'bcryptjs';

export const starterFactories = ['NM1', 'NM3', 'NM9', 'CN8', 'ATI'];
export const roleNames = ['viewer', 'engineer', 'operator', 'admin', 'plc_config','route_publish','plc_write'];
export const defaultLayout = {
  nodes: [{id: 'P1', x: 100, y: 100}, {id: 'P2', x: 400, y: 100}, {id: 'P3', x: 400, y: 300}],
  edges: [{from: 'P1', to: 'P2'}, {from: 'P2', to: 'P3'}]
};

export async function transaction(db, work) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function migrate(db, config, password) {
  await transaction(db, async client => {
    await client.query(`
      CREATE TABLE IF NOT EXISTS users(username text PRIMARY KEY, hash text NOT NULL, role text NOT NULL, factories text[] NOT NULL);
      CREATE TABLE IF NOT EXISTS layouts(factory text PRIMARY KEY, body jsonb NOT NULL);
      CREATE TABLE IF NOT EXISTS tasks(id bigserial PRIMARY KEY, factory text NOT NULL, target text NOT NULL,
        status text DEFAULT 'queued', assignment jsonb, created timestamptz DEFAULT now());
      ALTER TABLE users ADD COLUMN IF NOT EXISTS system_admin boolean NOT NULL DEFAULT false;
      ALTER TABLE layouts ADD COLUMN IF NOT EXISTS revision integer NOT NULL DEFAULT 0;
      ALTER TABLE tasks ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'transport';
      ALTER TABLE tasks ADD COLUMN IF NOT EXISTS vehicle text;
      CREATE INDEX IF NOT EXISTS tasks_factory_status_id ON tasks(factory,status,id);
      CREATE TABLE IF NOT EXISTS factories(code text PRIMARY KEY, name text NOT NULL,
        mode text NOT NULL DEFAULT 'simulation' CHECK(mode IN ('simulation','read-only')),
        speed integer NOT NULL DEFAULT 75 CHECK(speed BETWEEN 20 AND 250));
      CREATE TABLE IF NOT EXISTS factory_access(username text REFERENCES users(username) ON DELETE CASCADE,
        factory text REFERENCES factories(code), roles text[] NOT NULL, PRIMARY KEY(username,factory));
      CREATE TABLE IF NOT EXISTS vehicles(factory text REFERENCES factories(code), id text, name text NOT NULL,
        initial_node text, sim_node text, battery integer NOT NULL DEFAULT 80 CHECK(battery BETWEEN 0 AND 100),
        charge_until timestamptz, plc jsonb, PRIMARY KEY(factory,id));
      CREATE TABLE IF NOT EXISTS fault_log(id bigserial PRIMARY KEY, factory text NOT NULL REFERENCES factories(code),
        vehicle text NOT NULL, code text NOT NULL, detail text NOT NULL, created timestamptz NOT NULL DEFAULT now(),
        cleared timestamptz, acknowledged timestamptz, acknowledged_by text);
      CREATE INDEX IF NOT EXISTS fault_factory_id ON fault_log(factory,id DESC);
      CREATE UNIQUE INDEX IF NOT EXISTS fault_active ON fault_log(factory,vehicle,code) WHERE cleared IS NULL;
      CREATE TABLE IF NOT EXISTS schema_migrations(version integer PRIMARY KEY);
    `);
    const migration = await client.query('INSERT INTO schema_migrations VALUES(2) ON CONFLICT DO NOTHING RETURNING version');
    if (!migration.rowCount) return;
    const mode = config.mode === 'read-only' ? 'read-only' : 'simulation';
    const known = await client.query(`
      SELECT factory AS code FROM layouts UNION SELECT factory FROM tasks UNION SELECT unnest(factories) FROM users
    `);
    const codes = new Set([...starterFactories, ...known.rows.map(row => row.code)]);
    for (const entry of config.vehicles ?? []) codes.add(entry.factory);
    for (const code of codes) {
      await client.query('INSERT INTO factories(code,name,mode) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
        [code, 'Nhà máy ' + code, mode]);
      await client.query('INSERT INTO layouts(factory,body) VALUES($1,$2) ON CONFLICT DO NOTHING', [code, defaultLayout]);
      if (mode === 'simulation') {
        for (let i = 1; i <= 3; i++) {
          const id = code + '-AGV-' + i;
          await client.query('INSERT INTO vehicles(factory,id,name,initial_node,battery) VALUES($1,$2,$2,$3,$4) ON CONFLICT DO NOTHING',
            [code, id, 'P' + i, 90 - 10 * i]);
        }
      }
    }
    await client.query(`INSERT INTO users(username,hash,role,factories,system_admin)
      VALUES('admin',$1,'admin',$2,true) ON CONFLICT DO NOTHING`, [await bcrypt.hash(password, 12), starterFactories]);
    await client.query("UPDATE users SET system_admin=true WHERE username='admin' AND role='admin'");
    await client.query(`
      INSERT INTO factory_access(username,factory,roles)
      SELECT username, factory, CASE WHEN role='engineer' THEN ARRAY['engineer','operator'] ELSE ARRAY[role] END
      FROM users CROSS JOIN LATERAL (SELECT DISTINCT unnest(factories) AS factory) membership
      WHERE role IN ('viewer','engineer','operator','admin') ON CONFLICT DO NOTHING
    `);
    if (mode === 'read-only') {
      for (const entry of config.vehicles ?? []) {
        const plc = {host: entry.host, port: entry.port, battery: entry.start, rfid: entry.start + 1, status: entry.start + 2};
        await client.query(`INSERT INTO vehicles(factory,id,name,plc) VALUES($1,$2,$2,$3)
          ON CONFLICT(factory,id) DO UPDATE SET plc=EXCLUDED.plc`, [entry.factory, entry.id, plc]);
      }
    }
  });
}

export async function identity(db, username) {
  const {rows: [user]} = await db.query(`
    SELECT username,role,system_admin AS "systemAdmin",
      COALESCE((SELECT jsonb_object_agg(a.factory,a.roles) FROM factory_access a WHERE a.username=u.username),'{}') AS access,
      ARRAY(SELECT f.code FROM factories f WHERE u.system_admin OR EXISTS
        (SELECT 1 FROM factory_access a WHERE a.username=u.username AND a.factory=f.code) ORDER BY f.code) AS factories
    FROM users u WHERE username=$1
  `, [username]);
  return user;
}

export function can(user, factory, role = 'viewer') {
  if (!user?.factories.includes(factory)) return false;
  const grants = Object.hasOwn(user.access, factory) ? user.access[factory] : [];
  if(['plc_config','route_publish','plc_write'].includes(role)) return user.systemAdmin||grants.includes('admin')||grants.includes('engineer')&&grants.includes(role);
  return user.systemAdmin || grants.includes('admin') || (role === 'viewer' ? grants.length > 0 : grants.includes(role));
}

export const factoryLock = async (client, factory) => (await client.query(
  'SELECT * FROM factories WHERE code=$1 FOR UPDATE', [factory]
)).rows[0];

export const getLayout = async (client, factory) => (await client.query(
  'SELECT body,revision FROM layouts WHERE factory=$1', [factory]
)).rows[0];

export const getNavigation = async (client,factory) => (await client.query(`
  SELECT body->'nodes' AS nodes,body->'edges' AS edges,body->'cad'->>'unit' AS unit
  FROM layouts WHERE factory=$1
`,[factory])).rows[0];
