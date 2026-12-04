import {readFileSync} from 'node:fs';
import {transaction} from './store.js';
import {HttpError,identifier,integer,requireInput} from './validate.js';
import {statusGroups,statusIcons} from '../web/status-model.js';

const sql=readFileSync(new URL('./agv-status.sql',import.meta.url),'utf8');
const key=(scope,factory='',vehicle='')=>JSON.stringify([scope,factory,vehicle]);
const rowKey=row=>key(row.scope,row.factory,row.vehicle);
const validCode=code=>integer(code,0,65535);
const selection="SELECT scope,factory,vehicle,states,revision FROM agv_status_catalogs";

export async function migrateAgvStatus(db) {
  await transaction(db,async client=>{
    const migration=await client.query('INSERT INTO schema_migrations(version) VALUES(9) ON CONFLICT DO NOTHING RETURNING version');
    if(migration.rowCount) await client.query(sql);
  });
}

export function validateStates(states) {
  requireInput(Array.isArray(states),'Danh sách trạng thái không hợp lệ.');
  const seen=new Set();
  return states.map(row=>{
    const {code,name,color,icon,enabled,group}=row??{};
    requireInput(validCode(code)&&typeof name==='string'&&name.trim().length>0&&name.trim().length<=100&&
      typeof color==='string'&&/^#[a-f\d]{6}$/i.test(color)&&typeof icon==='string'&&Object.hasOwn(statusIcons,icon)&&
      typeof enabled==='boolean'&&typeof group==='string'&&Object.hasOwn(statusGroups,group),'Kiểm tra mã UINT16, tên, màu, biểu tượng và nhóm.');
    requireInput(!seen.has(code),'Mã trạng thái '+code+' bị trùng.');
    seen.add(code);
    return {code,name:name.trim(),color:color.toLowerCase(),icon,enabled,group};
  }).sort((a,b)=>a.code-b.code);
}

const catalogMap=rows=>new Map(rows.map(row=>[rowKey(row),row]));
function effective(catalogs,scope,factory,vehicle) {
  return (scope==='vehicle'&&catalogs.get(key('vehicle',factory,vehicle)))||
    (scope!=='global'&&catalogs.get(key('factory',factory)))||catalogs.get(key('global'));
}

export function createAgvStatuses(db) {
  let catalogs=new Map(),refreshing=Promise.resolve();
  const observed=new Map();
  const reload=()=>refreshing=refreshing.catch(()=>{}).then(async()=>{
    const {rows}=await db.query(selection);
    catalogs=catalogMap(rows);
  });
  const resolve=(factory,vehicle,code)=>effective(catalogs,'vehicle',factory,vehicle)?.states
    .find(entry=>entry.enabled&&entry.code===code)??null;

  async function observe(factory,vehicle,code,at) {
    if(!validCode(code)) return;
    const id=key('vehicle',factory,vehicle);
    if(observed.get(id)===code) return;
    await db.query(`INSERT INTO agv_status_changes(factory,vehicle,code,definition,observed_at)
      SELECT $1,$2,$3,$4,$5 WHERE $3 IS DISTINCT FROM
      (SELECT code FROM agv_status_changes WHERE factory=$1 AND vehicle=$2 ORDER BY id DESC LIMIT 1)`,
    [factory,vehicle,code,resolve(factory,vehicle,code),new Date(at)]);
    observed.set(id,code);
  }

  function read(scope,factory='',vehicle='') {
    const saved=catalogs.get(key(scope,factory,vehicle));
    const inherited=effective(catalogs,scope,factory,vehicle);
    return {scope,source:inherited.scope,revision:saved?.revision??null,states:inherited.states};
  }

  async function save(scope,factory,vehicle,body,actor) {
    const {revision,operation='save',all=false}=body??{};
    requireInput(revision===null||integer(revision,1,2147483647),'Thiếu phiên bản cấu hình.');
    requireInput(['save','restore','inherit'].includes(operation)&&!(scope==='global'&&operation==='inherit')&&
      typeof all==='boolean'&&(!all||scope==='global'),'Thao tác cấu hình không hợp lệ.');
    const states=operation==='save'?validateStates(body.states):null;
    await transaction(db,async client=>{
      // Serialize inheritance changes with edits at smaller scopes.
      await client.query("SELECT revision FROM agv_status_catalogs WHERE scope='global' FOR UPDATE");
      const args=[scope,factory,vehicle];
      const {rows:[previous]}=await client.query(selection+' WHERE scope=$1 AND factory=$2 AND vehicle=$3',args);
      if((previous?.revision??null)!==revision) throw new HttpError(409,'Cấu hình đã được thay đổi. Tải lại rồi thử lại.');
      if(all) {
        const {rows}=await client.query("DELETE FROM agv_status_catalogs WHERE scope IN ('factory','vehicle') RETURNING *");
        for(const row of rows) await audit(client,[row.scope,row.factory,row.vehicle],actor,row.states,null,'inherit');
      }
      if(operation==='inherit') {
        await client.query('DELETE FROM agv_status_catalogs WHERE scope=$1 AND factory=$2 AND vehicle=$3',args);
        await audit(client,args,actor,previous?.states,null,operation);
      } else {
        const entries=operation==='restore'?(await client.query(selection+" WHERE scope='default'")).rows[0].states:states;
        await client.query(`INSERT INTO agv_status_catalogs(scope,factory,vehicle,states)
          VALUES($1,$2,$3,$4) ON CONFLICT(scope,factory,vehicle) DO UPDATE
          SET states=EXCLUDED.states,revision=DEFAULT`,[...args,JSON.stringify(entries)]);
        await audit(client,args,actor,previous?.states,entries,operation);
      }
    });
    await reload();
    return read(scope,factory,vehicle);
  }

  return {reload,resolve,observe,read,save};
}

async function audit(client,args,actor,previous,current,operation) {
  await client.query(`INSERT INTO agv_status_catalog_audit(scope,factory,vehicle,actor,previous,current,operation)
    VALUES($1,$2,$3,$4,$5,$6,$7)`,[...args,actor,previous&&JSON.stringify(previous),current&&JSON.stringify(current),operation]);
}

export function registerAgvStatusApi(api,scope,systemOnly,handle,db,statuses) {
  api.get('/agv-status',systemOnly,handle(async(_req,res)=>res.json(statuses.read('global'))));
  api.get('/agv-status/audit',systemOnly,handle(async(_req,res)=>{
    const {rows}=await db.query('SELECT scope,factory,vehicle,actor,at,operation FROM agv_status_catalog_audit ORDER BY id DESC LIMIT 100');
    res.json(rows);
  }));
  api.put('/agv-status',systemOnly,handle(async(req,res)=>res.json(await statuses.save('global','','',req.body,req.user.username))));
  async function vehicleId(factory,vehicle) {
    if(!identifier(vehicle)||!(await db.query('SELECT 1 FROM vehicles WHERE factory=$1 AND id=$2',[factory,vehicle])).rowCount) {
      throw new HttpError(404,'Không tìm thấy AGV tại nhà máy.');
    }
    return vehicle;
  }
  const base='/f/:f/agv-status';
  api.get(base,scope('admin',async(_req,res,factory)=>res.json(statuses.read('factory',factory))));
  api.put(base,scope('admin',async(req,res,factory)=>res.json(await statuses.save('factory',factory,'',req.body,req.user.username))));
  api.get(base+'/vehicle/:id',scope('admin',async(req,res,factory)=>
    res.json(statuses.read('vehicle',factory,await vehicleId(factory,req.params.id)))));
  api.put(base+'/vehicle/:id',scope('admin',async(req,res,factory)=>
    res.json(await statuses.save('vehicle',factory,await vehicleId(factory,req.params.id),req.body,req.user.username))));
  api.get(base+'/history',scope('viewer',async(req,res,factory)=>{
    const vehicle=req.query.vehicle===undefined?null:await vehicleId(factory,req.query.vehicle);
    const {rows}=await db.query(`SELECT vehicle,code,definition,observed_at AS "observedAt"
      FROM agv_status_changes WHERE factory=$1 AND ($2::text IS NULL OR vehicle=$2)
      ORDER BY id DESC LIMIT 200`,[factory,vehicle]);
    res.json(rows);
  }));
  api.get(base+'/audit',scope('admin',async(_req,res,factory)=>{
    const {rows}=await db.query(`SELECT scope,vehicle,actor,at,operation
      FROM agv_status_catalog_audit WHERE factory=$1 ORDER BY id DESC LIMIT 100`,[factory]);
    res.json(rows);
  }));
}
