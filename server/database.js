import {readFileSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import pg from 'pg';
import {migrate} from './store.js';
import {migrateCad} from './cad-store.js';
import {migratePlc} from './plc/store.js';
import {migrateProgramming} from './programming/store.js';
import {migrateRoutes} from './programming/routes-store.js';
import {migrateActivity} from './programming/activity.js';
import {migrateDrawings} from './drawings.js';

export const legacy=JSON.parse(readFileSync(new URL('./plc.json',import.meta.url),'utf8'));
export const openDatabase=(connectionString)=>new pg.Pool({connectionString,connectionTimeoutMillis:5000});
export async function lockDatabase(db,{retryMs=0,signal}={}) {
  const lease=await db.connect();
  try {
    const deadline=Date.now()+retryMs;
    do {
      signal?.throwIfAborted();
      const {rows:[lock]}=await lease.query('SELECT pg_try_advisory_lock(24628, hashtext(current_schema())) AS acquired');
      if(lock.acquired) return lease;
      if(Date.now()>=deadline) break;
      await delay(Math.min(200,deadline-Date.now()),undefined,{signal});
    } while(Date.now()<=deadline);
    throw Object.assign(Error('Schema đang do một tiến trình AGV FMS sử dụng. Dừng phiên đó trước khi chạy lại.'),{code:'AGV_SCHEMA_IN_USE'});
  } catch(error) {
    lease.release(true);
    throw error;
  }
}
export async function unlockDatabase(lease) {
  try {
    await lease.query('SELECT pg_advisory_unlock(24628, hashtext(current_schema()))');
  } finally {
    lease.release(true);
  }
}
export async function migrateDatabase(db,password) {
  if(typeof password!=='string'||password.length<12) throw Object.assign(Error('ADMIN_PASSWORD cần ít nhất 12 ký tự.'),{code:'AGV_ADMIN_PASSWORD'});
  await migrate(db,legacy,password);
  await migrateCad(db);
  await migratePlc(db);
  await migrateProgramming(db);
  await migrateRoutes(db);
  await migrateActivity(db);
  await migrateDrawings(db);
}
export async function databaseFingerprint(db) {
  const {rows}=await db.query('SELECT table_name FROM information_schema.tables WHERE table_schema=current_schema()');
  const known=new Set(rows.map(row=>row.table_name));
  const result={};
  for(const table of ['users','factories','layouts','tasks','vehicles','layout_versions','cad_drafts','plc_connections',
    'plc_tags','telemetry_history','rfid_nodes','routes','route_versions','maintenance_records']) {
    if(known.has(table)) {
      const {rows:[row]}=await db.query('SELECT count(*)::integer AS count FROM '+table);
      result[table]=row.count;
    }
  }
  if(known.has('layouts')) {
    const {rows:[row]}=await db.query("SELECT md5(string_agg(factory||revision::text||body::text,chr(10) ORDER BY factory)) AS hash FROM layouts");
    result.layoutHash=row.hash;
  }
  return result;
}
