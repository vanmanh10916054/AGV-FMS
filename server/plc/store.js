import {transaction} from '../store.js';
import {legacyConfig,legacyTags} from './config.js';

export async function migratePlc(db) {
  await transaction(db,async client=>{
    await client.query(`
      CREATE TABLE IF NOT EXISTS plc_connections(
        factory_id text, vehicle_id text, config jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY(factory_id,vehicle_id), FOREIGN KEY(factory_id,vehicle_id) REFERENCES vehicles(factory,id)
      );
      CREATE TABLE IF NOT EXISTS plc_tags(
        factory_id text, vehicle_id text, tag_id text, config jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY(factory_id,vehicle_id,tag_id), FOREIGN KEY(factory_id,vehicle_id) REFERENCES vehicles(factory,id)
      );
      CREATE TABLE IF NOT EXISTS plc_tag_templates(
        factory_id text REFERENCES factories(code), template_id text, name text NOT NULL, tags jsonb NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(factory_id,template_id)
      );
      CREATE TABLE IF NOT EXISTS telemetry_history(
        factory_id text NOT NULL,vehicle_id text NOT NULL,tag_id text NOT NULL,sampled_at timestamptz NOT NULL,
        value double precision NOT NULL,quality text NOT NULL,
        PRIMARY KEY(factory_id,vehicle_id,tag_id,sampled_at)
      );
      CREATE INDEX IF NOT EXISTS telemetry_history_time ON telemetry_history(sampled_at);
      CREATE TABLE IF NOT EXISTS communication_events(
        id bigserial PRIMARY KEY,factory_id text NOT NULL,vehicle_id text NOT NULL,occurred_at timestamptz NOT NULL DEFAULT now(),
        code text NOT NULL,end_code integer
      );
      CREATE INDEX IF NOT EXISTS communication_events_by_vehicle ON communication_events(factory_id,vehicle_id,occurred_at DESC);
      CREATE INDEX IF NOT EXISTS communication_events_time ON communication_events(occurred_at);
      CREATE TABLE IF NOT EXISTS alarm_events(
        id bigserial PRIMARY KEY,factory_id text NOT NULL,vehicle_id text NOT NULL,code text NOT NULL,detail text NOT NULL,
        started_at timestamptz NOT NULL DEFAULT now(),ended_at timestamptz,acknowledged_at timestamptz,acknowledged_by text
      );
      CREATE UNIQUE INDEX IF NOT EXISTS alarm_events_active ON alarm_events(factory_id,vehicle_id,code) WHERE ended_at IS NULL;
      CREATE INDEX IF NOT EXISTS alarm_events_by_vehicle ON alarm_events(factory_id,vehicle_id,started_at DESC);
      CREATE INDEX IF NOT EXISTS alarm_events_factory_time ON alarm_events(factory_id,started_at DESC);
    `);
    const inserted=await client.query('INSERT INTO schema_migrations(version) VALUES(4) ON CONFLICT DO NOTHING RETURNING version');
    if(!inserted.rowCount) return;
    const {rows}=await client.query('SELECT factory,id,plc FROM vehicles WHERE plc IS NOT NULL');
    for(const row of rows) {
      // Older deployments could use DNS in plc.json. Preserve the source record while requiring numeric endpoints here.
      try {legacyConfig(row.plc);legacyTags(row.plc);}
      catch {continue;}
      await writeLegacyPlc(client,row.factory,row.id,row.plc);
    }
  });
}

export async function putConnection(client,factory,id,config) {
  await client.query(`INSERT INTO plc_connections(factory_id,vehicle_id,config) VALUES($1,$2,$3)
    ON CONFLICT(factory_id,vehicle_id) DO UPDATE SET config=EXCLUDED.config,updated_at=now()`,[factory,id,config]);
}
export async function putTag(client,factory,id,tag) {
  await client.query(`INSERT INTO plc_tags(factory_id,vehicle_id,tag_id,config) VALUES($1,$2,$3,$4)
    ON CONFLICT(factory_id,vehicle_id,tag_id) DO UPDATE SET config=EXCLUDED.config,updated_at=now()`,[factory,id,tag.id,tag]);
}
export async function writeLegacyPlc(client,factory,id,plc) {
  await putConnection(client,factory,id,legacyConfig(plc));
  for(const tag of legacyTags(plc)) await putTag(client,factory,id,tag);
}

export async function loadPlc(db) {
  const {rows}=await db.query(`SELECT v.factory,v.id,v.name,f.mode,c.config,c.updated_at,
    COALESCE((SELECT jsonb_agg(t.config ORDER BY t.tag_id) FROM plc_tags t
      WHERE t.factory_id=v.factory AND t.vehicle_id=v.id),'[]') AS tags
    FROM vehicles v JOIN factories f ON f.code=v.factory
      LEFT JOIN plc_connections c ON c.factory_id=v.factory AND c.vehicle_id=v.id
    WHERE f.mode='read-only' OR c.config @> '{"mode":"read-only","standalone":true}' ORDER BY v.factory,v.id`);
  const {rows:layouts}=await db.query(`SELECT l.factory,l.revision,l.body->'nodes' AS nodes,l.body->'edges' AS edges,
    COALESCE((SELECT jsonb_object_agg(r.uid::text,jsonb_build_object('x',r.x,'y',r.y,'id',r.id))
      FROM rfid_nodes r WHERE r.factory_id=l.factory AND r.active),'{}') AS rfids
    FROM layouts l WHERE l.factory=ANY($1)`,[[...new Set(rows.map(row=>row.factory))]]);
  return {rows,layouts:new Map(layouts.map(row=>[row.factory,row]))};
}
