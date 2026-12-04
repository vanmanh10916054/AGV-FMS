import {readFileSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import pg from 'pg';
import {isIP} from 'node:net';
import {migrate} from './store.js';
import {migrateCad} from './cad-store.js';
import {migrateAgvStatus} from './agv-status.js';
import {migratePlc} from './plc/store.js';
import {migratePlcAllowlist} from './plc/allowlist.js';
import {migrateProgramming} from './programming/store.js';
import {migrateRouteTransfers} from './plc/route-transfer.js';
import {migrateRoutes} from './programming/routes-store.js';
import {migrateActivity} from './programming/activity.js';
import {migrateDrawings} from './drawings.js';

export const legacy=JSON.parse(readFileSync(new URL('./plc.json',import.meta.url),'utf8'));
export const openDatabase=(connectionString,options={})=>new pg.Pool({connectionString,connectionTimeoutMillis:5000,...options});
const schemaLock=24628;
export function listenerUrl({address,port}) {
  const host=address==='0.0.0.0'?'127.0.0.1':address==='::'?'::1':address;
  return 'http://'+(isIP(host)===6?'['+host+']':host)+':'+port;
}

async function schemaOwner(client,key) {
  const {rows:[owner]}=await client.query(`SELECT l.pid AS "pgPid",a.application_name AS name
    FROM pg_locks l LEFT JOIN pg_stat_activity a ON a.pid=l.pid
    WHERE l.locktype='advisory' AND l.granted AND l.objsubid=2 AND l.classid=$1::oid
    AND l.objid=(($2::bigint+4294967296)%4294967296)::oid
    AND l.database=(SELECT oid FROM pg_database WHERE datname=current_database())`,[schemaLock,key]);
  if(!owner) return;
  const label=/^agv:([sm]):([1-9]\d*)(?:\|([0-9a-fA-F.:]+)\|([1-9]\d{0,4}))?$/.exec(owner.name??'');
  const pid=label&&Number(label[2]);
  const url=label?.[1]==='s'&&isIP(label[3]??'')&&Number(label[4])<=65535?
    listenerUrl({address:label[3],port:Number(label[4])}):null;
  return {pgPid:owner.pgPid,kind:label?.[1]==='m'?'migration':label?'server':null,pid,url};
}

export async function lockDatabase(db,{retryMs=0,signal,role='migration',onLost=()=>{}}={}) {
  signal?.throwIfAborted();
  const client=await db.connect();
  const handleError=error=>onLost(error);
  client.on('error',handleError);
  let key,locked=false;
  try {
    const result=await client.query('SELECT hashtext(current_schema()) AS key');
    key=result.rows[0].key;
    const deadline=Date.now()+retryMs;
    let owner;
    for(;;) {
      signal?.throwIfAborted();
      const {rows:[result]}=await client.query('SELECT pg_try_advisory_lock($1::int,$2::int) AS acquired',[schemaLock,key]);
      if(result.acquired) {
        locked=true;
        const lease={client,key,handleError};
        await publishDatabaseOwner(lease,role);
        signal?.throwIfAborted();
        return lease;
      }
      owner=await schemaOwner(client,key);
      if(owner?.url||Date.now()>=deadline) break;
      await delay(Math.min(200,deadline-Date.now()),undefined,{signal});
    }
    const message=owner?.url?'AGV FMS đang chạy · PID '+owner.pid+' · '+owner.url+' · PostgreSQL PID '+owner.pgPid:
      'Schema đang được sử dụng'+(owner?.kind==='migration'?' bởi migration AGV FMS':'')+
      (owner?.pid?' · PID '+owner.pid:'')+(owner?.pgPid?' · PostgreSQL PID '+owner.pgPid:'')+
      '. Chờ phiên giữ khóa hoàn tất rồi chạy lại.';
    throw Object.assign(Error(message),{code:'AGV_SCHEMA_IN_USE',owner});
  } catch(error) {
    if(locked) await unlockDatabase({client,key,handleError}).catch(()=>{});
    else {client.release(true);client.off('error',handleError);}
    throw error;
  }
}

export async function publishDatabaseOwner({client},role,address) {
  const connection=address&&isIP(address.address)?'|'+address.address+'|'+address.port:'';
  await client.query("SELECT set_config('application_name',$1,false)",['agv:'+(role==='server'?'s':'m')+':'+process.pid+connection]);
}

export async function unlockDatabase(lease) {
  if(!lease||lease.released) return;
  lease.released=true;
  const {client,key,handleError}=lease;
  try {
    const {rows:[result]}=await client.query('SELECT pg_advisory_unlock($1::int,$2::int) AS released',[schemaLock,key]);
    if(!result.released) throw Object.assign(Error('Phiên PostgreSQL không còn giữ khóa schema.'),{code:'AGV_LOCK_LOST'});
  } finally {
    client.release(true);
    client.off('error',handleError);
  }
}
export async function migrateDatabase(db,password) {
  if(typeof password!=='string'||password.length<12) throw Object.assign(Error('ADMIN_PASSWORD cần ít nhất 12 ký tự.'),{code:'AGV_ADMIN_PASSWORD'});
  await migrate(db,legacy,password);
  await migrateCad(db);
  await migratePlc(db);
  await migrateAgvStatus(db);
  await migratePlcAllowlist(db);
  await migrateProgramming(db);
  await migrateRoutes(db);
  await migrateRouteTransfers(db);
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
