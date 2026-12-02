import {HttpError,identifier,requireInput} from '../validate.js';

export async function migrateActivity(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS maintenance_records(
      id bigserial PRIMARY KEY,factory_id text REFERENCES factories(code),vehicle_id text,
      title text NOT NULL,notes text NOT NULL,due_date date NOT NULL,
      status text NOT NULL DEFAULT 'planned' CHECK(status IN ('planned','completed')),
      author text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),completed_at timestamptz,completed_by text,
      FOREIGN KEY(factory_id,vehicle_id) REFERENCES vehicles(factory,id)
    );
    CREATE INDEX IF NOT EXISTS maintenance_due_by_factory ON maintenance_records(factory_id,status,due_date);
    INSERT INTO schema_migrations(version) VALUES(7) ON CONFLICT DO NOTHING;
  `);
}
const validDate=value=>{
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)||value.startsWith('0000')) return false;
  const parsed=Date.parse(value);
  return Number.isFinite(parsed)&&new Date(parsed).toISOString().slice(0,10)===value;
};
export function registerActivity(api,scope,db,runtime) {
  api.get('/f/:f/activity/kpi',scope('viewer',async(req,res,factory)=>{
    const {rows:[row]}=await db.query(`SELECT f.mode,
      (SELECT COUNT(*)::int FROM alarm_events WHERE factory_id=$1 AND ended_at IS NULL) AS alarms,
      (SELECT COUNT(*)::int FROM alarm_events WHERE factory_id=$1 AND started_at>=now()-interval '24 hours') AS alarms24h,
      (SELECT COUNT(*)::int FROM communication_events WHERE factory_id=$1 AND occurred_at>=now()-interval '24 hours' AND code='OFFLINE') AS outages24h,
      (SELECT COUNT(*)::int FROM maintenance_records WHERE factory_id=$1 AND status='planned' AND due_date<=current_date) AS due
      FROM factories f WHERE code=$1`,[factory]);
    const fleet=runtime.snapshot(factory,row.mode).vehicles;
    const tags=fleet.flatMap(vehicle=>vehicle.telemetry??[]);
    res.json({...row,total:fleet.length,online:fleet.filter(vehicle=>vehicle.online).length,good:tags.filter(tag=>tag.quality==='GOOD').length,tags:tags.length});
  }));
  api.get('/f/:f/activity/maintenance',scope('viewer',async(req,res,factory)=>{
    const {rows}=await db.query(`SELECT id::text,vehicle_id AS vehicle,title,notes,due_date::text AS "dueDate",status,
      author,completed_at AS "completedAt",completed_by AS "completedBy" FROM maintenance_records WHERE factory_id=$1
      ORDER BY (status='planned') DESC,due_date,id DESC LIMIT 250`,[factory]);
    res.json(rows);
  }));
  api.post('/f/:f/activity/maintenance',scope('engineer',async(req,res,factory)=>{
    const {vehicle=null,title,notes='',dueDate}=req.body??{};
    requireInput((!vehicle||identifier(vehicle))&&typeof title==='string'&&title.trim()&&title.length<=100&&
      typeof notes==='string'&&notes.length<=500&&validDate(dueDate),'Kiểm tra tiêu đề, AGV và ngày hẹn bảo trì.');
    if(vehicle&&!(await db.query('SELECT 1 FROM vehicles WHERE factory=$1 AND id=$2',[factory,vehicle])).rowCount) {
      throw new HttpError(404,'AGV không thuộc nhà máy.');
    }
    await db.query(`INSERT INTO maintenance_records(factory_id,vehicle_id,title,notes,due_date,author) VALUES($1,$2,$3,$4,$5,$6)`,
      [factory,vehicle||null,title.trim(),notes,dueDate,req.user.username]);
    res.sendStatus(204);
  }));
  api.post('/f/:f/activity/maintenance/:id/complete',scope('engineer',async(req,res,factory)=>{
    requireInput(/^\d{1,18}$/.test(req.params.id),'Mã bảo trì không hợp lệ.');
    const done=await db.query(`UPDATE maintenance_records SET status='completed',completed_at=now(),completed_by=$3
      WHERE factory_id=$1 AND id=$2 AND status='planned'`,[factory,req.params.id,req.user.username]);
    if(!done.rowCount) throw new HttpError(404,'Không có lịch bảo trì đang mở.');
    res.sendStatus(204);
  }));
}
