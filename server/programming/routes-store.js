import {getLayout,transaction} from '../store.js';
import {allRfids} from './rfid-store.js';
import {validateRoute} from '../../web/programming/validation.js';
import {groups,routeName} from '../../web/programming/model.js';

export async function seedRoutes(client,factory) {
  for(const [key,group] of Object.entries(groups)) {
    await client.query('INSERT INTO route_groups(factory_id,group_id,name) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
      [factory,key,group.label]);
    await client.query('INSERT INTO plc_route_mappings(factory_id,group_id,config) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
      [factory,key,{selectorDevice:key==='route'?'D20':null,wordOrder:null,actionType:null,unused:null,termination:null,activeGroupValue:null}]);
    const presets=Array.from({length:group.count},(_,i)=>({number:i+1,name:routeName(key,i+1),
      selector:key==='route'?'D20':null,value:key==='route'?i+1:null}));
    await client.query(`INSERT INTO routes(factory_id,group_id,route_number,name,layout_version,selector_device,selector_value,created_by,updated_by)
      SELECT $1,$2,p.number,p.name,l.revision,p.selector,p.value,'system','system'
      FROM jsonb_to_recordset($3) AS p(number integer,name text,selector text,value integer)
      JOIN layouts l ON l.factory=$1 ON CONFLICT DO NOTHING`,[factory,key,JSON.stringify(presets)]);
  }
}

export async function migrateRoutes(db) {
  await transaction(db,async client=>{
    await client.query(`
      CREATE TABLE IF NOT EXISTS route_groups(
        factory_id text REFERENCES factories(code),group_id text,name text NOT NULL,PRIMARY KEY(factory_id,group_id)
      );
      CREATE TABLE IF NOT EXISTS plc_route_mappings(
        factory_id text,group_id text,config jsonb NOT NULL,updated_at timestamptz NOT NULL DEFAULT now(),
        updated_by text,PRIMARY KEY(factory_id,group_id),
        FOREIGN KEY(factory_id,group_id) REFERENCES route_groups(factory_id,group_id)
      );
      CREATE TABLE IF NOT EXISTS routes(
        factory_id text,route_id bigserial,group_id text NOT NULL,route_number integer NOT NULL CHECK(route_number BETWEEN 1 AND 65535),
        name text NOT NULL,description text NOT NULL DEFAULT '',layout_version integer NOT NULL,selector_device text,
        selector_value integer CHECK(selector_value BETWEEN 0 AND 65535),max_steps integer NOT NULL DEFAULT 24 CHECK(max_steps=24),
        revision integer NOT NULL DEFAULT 0,status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published','archived')),
        published_version integer,created_by text NOT NULL,updated_by text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY(factory_id,route_id),UNIQUE(factory_id,group_id,route_number),
        FOREIGN KEY(factory_id,group_id) REFERENCES route_groups(factory_id,group_id)
      );
      CREATE TABLE IF NOT EXISTS route_steps(
        factory_id text,route_id bigint,step_id bigserial,sequence integer CHECK(sequence BETWEEN 1 AND 24),
        rfid_id uuid NOT NULL,uid bigint NOT NULL CHECK(uid BETWEEN 0 AND 4294967295),
        action_code integer NOT NULL CHECK(action_code BETWEEN 1 AND 14),note text NOT NULL,
        PRIMARY KEY(factory_id,route_id,sequence),UNIQUE(step_id),
        FOREIGN KEY(factory_id,route_id) REFERENCES routes(factory_id,route_id),
        FOREIGN KEY(factory_id,rfid_id) REFERENCES rfid_nodes(factory_id,id),
        FOREIGN KEY(factory_id,action_code) REFERENCES action_library(factory_id,code)
      );
      CREATE TABLE IF NOT EXISTS route_versions(
        factory_id text,route_id bigint,version integer,state text NOT NULL CHECK(state IN ('draft','published','archived')),
        snapshot jsonb NOT NULL,author text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY(factory_id,route_id,version),FOREIGN KEY(factory_id,route_id) REFERENCES routes(factory_id,route_id)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS route_versions_published ON route_versions(factory_id,route_id) WHERE state='published';
      CREATE TABLE IF NOT EXISTS route_audit_logs(
        audit_id bigserial PRIMARY KEY,factory_id text REFERENCES factories(code),route_id bigint,
        actor text NOT NULL,event text NOT NULL,details jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),
        FOREIGN KEY(factory_id,route_id) REFERENCES routes(factory_id,route_id)
      );
      CREATE INDEX IF NOT EXISTS route_audit_factory_time ON route_audit_logs(factory_id,created_at DESC,audit_id DESC)
    `);
    await client.query('ALTER TABLE route_steps ALTER COLUMN action_code DROP NOT NULL, ADD COLUMN IF NOT EXISTS path_key text');
    const version=await client.query('INSERT INTO schema_migrations(version) VALUES(6) ON CONFLICT DO NOTHING RETURNING version');
    if(!version.rowCount) return;
    const {rows}=await client.query('SELECT code FROM factories');
    for(const row of rows) await seedRoutes(client,row.code);
  });
}

const cols=`r.route_id::text AS id,r.factory_id AS factory,r.group_id AS "group",r.route_number AS number,r.name,r.description,
  r.layout_version AS "layoutVersion",r.selector_device AS "selectorDevice",r.selector_value AS "selectorValue",
  r.max_steps AS "maxSteps",r.revision,r.status,r.published_version AS "publishedVersion",r.created_by AS "createdBy",
  r.updated_by AS "updatedBy",r.created_at AS "createdAt",r.updated_at AS "updatedAt"`;
export async function listRoutes(db,factory) {
  const {rows}=await db.query('SELECT '+cols+`,(SELECT count(*)::integer FROM route_steps s
    WHERE s.factory_id=r.factory_id AND s.route_id=r.route_id) AS "stepCount"
    FROM routes r WHERE r.factory_id=$1 ORDER BY r.group_id,r.route_number`,[factory]);
  return rows;
}
export async function readRoute(db,factory,id) {
  const {rows:[route]}=await db.query('SELECT '+cols+' FROM routes r WHERE r.factory_id=$1 AND r.route_id=$2',[factory,id]);
  if(!route) return;
  const {rows}=await db.query(`SELECT step_id::text AS id,sequence,rfid_id::text AS "rfidId",uid,action_code AS action,note,path_key AS "pathKey"
    FROM route_steps WHERE factory_id=$1 AND route_id=$2 ORDER BY sequence`,[factory,id]);
  return {...route,steps:rows.map(row=>({...row,uid:Number(row.uid)}))};
}
export async function readMappings(db,factory) {
  const {rows}=await db.query('SELECT group_id AS "group",config FROM plc_route_mappings WHERE factory_id=$1 ORDER BY group_id',[factory]);
  return Object.fromEntries(rows.map(row=>[row.group,row.config]));
}
export async function auditRoute(db,factory,id,author,event,details={}) {
  await db.query('INSERT INTO route_audit_logs(factory_id,route_id,actor,event,details) VALUES($1,$2,$3,$4,$5)',
    [factory,id,author,event,details]);
}
export async function syncRouteRfidUids(db,factory,changed,actor) {
  const byId=new Map(changed.map(card=>[card.id,card.uid]));
  const {rows}=await db.query(`SELECT DISTINCT r.route_id::text AS id FROM routes r
    JOIN route_steps s USING (factory_id,route_id) WHERE r.factory_id=$1 AND r.status<>'archived'
    AND s.rfid_id=ANY($2::uuid[])`,[factory,[...byId.keys()]]);
  if(!rows.length) return;

  const layout=await getLayout(db,factory);
  const cards=await allRfids(db,factory);
  const mappings=await readMappings(db,factory);
  for(const {id} of rows) {
    const route=await readRoute(db,factory,id);
    const steps=route.steps.map(step=>{
      const uid=byId.get(step.rfidId);
      return uid===undefined||step.uid===uid?step:{...step,uid};
    });
    if(steps.every((step,i)=>step===route.steps[i])) continue;
    const {canSavePayload,geometryVerified,issues}=validateRoute({...route,steps},layout.body,layout.revision,cards,mappings[route.group]);
    await saveRoute(db,route,route,steps,actor,{event:'RFID_UID_UPDATED',audit:{canSavePayload,geometryVerified,issues}});
  }
}

export async function saveRoute(db,route,input,steps,actor,{event='SAVE',activation=null,audit={}}={}) {
  const {factory,id}=route;
  const state=activation?'published':'draft';
  await db.query(`UPDATE routes SET name=$3,description=$4,layout_version=$5,selector_device=$6,selector_value=$7,
    revision=revision+1,status=$9,published_version=CASE WHEN $9='published' THEN revision+1 ELSE published_version END,
    updated_by=$8,updated_at=now() WHERE factory_id=$1 AND route_id=$2`,
  [factory,id,input.name,input.description,input.layoutVersion,input.selectorDevice,input.selectorValue,actor,state]);
  await db.query('DELETE FROM route_steps WHERE factory_id=$1 AND route_id=$2',[factory,id]);
  if(steps.length) await db.query(`INSERT INTO route_steps(factory_id,route_id,sequence,rfid_id,uid,action_code,note,path_key)
    SELECT $1,$2,sequence,"rfidId",uid,action,note,"pathKey" FROM jsonb_to_recordset($3)
    AS s(sequence integer,"rfidId" uuid,uid bigint,action integer,note text,"pathKey" text)`,
  [factory,id,JSON.stringify(steps)]);
  const saved=await readRoute(db,factory,id);
  if(activation) await db.query("UPDATE route_versions SET state='archived' WHERE factory_id=$1 AND route_id=$2 AND state='published'",[factory,id]);
  const snapshot=activation?{...saved,...activation}:saved;
  await db.query('INSERT INTO route_versions(factory_id,route_id,version,state,snapshot,author) VALUES($1,$2,$3,$4,$5,$6)',
    [factory,id,saved.revision,state,snapshot,actor]);
  await auditRoute(db,factory,id,actor,event,{revision:saved.revision,activeVersion:saved.publishedVersion,...audit});
  return saved;
}
