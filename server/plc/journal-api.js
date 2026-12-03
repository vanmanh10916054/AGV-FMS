import {HttpError,identifier,integer,requireInput} from '../validate.js';

export function registerJournalApi(api,scope,db,service) {
  api.get('/f/:f/plc/diagnostics',scope('plc_config',async(req,res,factory)=>{
    const {rows:vehicles}=await db.query(`SELECT v.id,v.name,f.mode,c.config
      FROM vehicles v JOIN factories f ON f.code=v.factory LEFT JOIN plc_connections c
        ON c.factory_id=v.factory AND c.vehicle_id=v.id WHERE v.factory=$1 ORDER BY v.id`,[factory]);
    const live=new Map(service.inspect(factory).map(value=>[value.id,value]));
    const {rows:events}=await db.query(`SELECT id,vehicle_id,occurred_at,code,end_code FROM communication_events
      WHERE factory_id=$1 ORDER BY id DESC LIMIT 100`,[factory]);
    res.json({vehicles:vehicles.map(({id,name,config})=>{
      const data=live.get(id);
      const state=!config||config.mode==='simulation'?'simulation':
        !service.allows(config.host,config.port,factory,id)?'disallowed':!config.enabled?'disabled':'disconnected';
      return {id,name,state,mode:config?.mode??'simulation',quality:state==='simulation'?'simulation':'offline',
        host:config?.host,port:config?.port,...data};
    }),events});
  }));

  api.get('/f/:f/plc/alarms',scope('viewer',async(req,res,factory)=>{
    const {rows}=await db.query(`SELECT id,vehicle_id,code,detail,started_at,ended_at,acknowledged_at,acknowledged_by
      FROM alarm_events WHERE factory_id=$1 ORDER BY (ended_at IS NULL) DESC, id DESC LIMIT 300`,[factory]);
    res.json(rows);
  }));
  api.post('/f/:f/plc/alarms/:id/ack',scope('operator',async(req,res,factory)=>{
    requireInput(/^\d{1,18}$/.test(req.params.id),'Mã cảnh báo không hợp lệ.');
    const result=await db.query(`UPDATE alarm_events SET acknowledged_at=COALESCE(acknowledged_at,now()),
      acknowledged_by=COALESCE(acknowledged_by,$3) WHERE factory_id=$1 AND id=$2`,[factory,req.params.id,req.user.username]);
    if(!result.rowCount) throw new HttpError(404,'Không tìm thấy cảnh báo.');
    res.sendStatus(204);
  }));

  api.get('/f/:f/plc/history/:id/tags',scope('viewer',async(req,res,factory)=>{
    const {id}=req.params;
    requireInput(identifier(id),'Mã AGV không hợp lệ.');
    const {rows}=await db.query(`SELECT tag_id AS id, MAX(name) AS name,MAX(unit) AS unit FROM (
      SELECT tag_id,config->>'name' AS name,config->>'unit' AS unit FROM plc_tags WHERE factory_id=$1 AND vehicle_id=$2
      UNION ALL
      SELECT DISTINCT tag_id,NULL,NULL FROM telemetry_history WHERE factory_id=$1 AND vehicle_id=$2
      ) t GROUP BY tag_id ORDER BY tag_id LIMIT 250`,[factory,id]);
    res.json(rows);
  }));
  api.get('/f/:f/plc/history/:id',scope('viewer',async(req,res,factory)=>{
    const {id}=req.params,{tag}=req.query;
    const hours=req.query.hours===undefined?24:Number(req.query.hours);
    requireInput(identifier(id)&&identifier(tag)&&integer(hours,1,168),'Chọn AGV, tag và khoảng từ 1 đến 168 giờ.');
    const seconds=Math.ceil(hours*3600/900);
    const {rows}=await db.query(`SELECT date_bin($5::integer*interval '1 second',sampled_at,
      timestamptz '2000-01-01 00:00:00+00') AS time, AVG(value) AS value,MIN(value) AS min,
      MAX(value) AS max,COUNT(*)::integer AS samples
      FROM telemetry_history WHERE factory_id=$1 AND vehicle_id=$2 AND tag_id=$3
      AND sampled_at>=now()-($4::integer*interval '1 hour') GROUP BY time ORDER BY time`,[factory,id,tag,hours,seconds]);
    res.json({hours,seconds,points:rows});
  }));
}
