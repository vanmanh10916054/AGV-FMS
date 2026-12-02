import {isOn,keyFor} from './projection.js';

const timeoutCodes=new Set(['CONNECT_TIMEOUT','READ_TIMEOUT']);
const limits=(value,min,max,fallback)=>{
  const number=Number(value);
  return Number.isInteger(number)&&number>=min&&number<=max?number:fallback;
};
const rowKey=(factory,id,code)=>JSON.stringify([factory,id,code]);
const number=value=>typeof value==='number'&&Number.isFinite(value);
const breached=(value,low,high)=>number(value)&&((low!==null&&value<low)||(high!==null&&value>high));

export function alarmConditions(agent,vehicle,now=Date.now()) {
  const {config,items,client}=agent;
  const fields=new Map(vehicle.telemetry.map(item=>[item.signal,item]));
  const good=signal=>fields.get(signal)?.quality==='GOOD'?fields.get(signal).value:undefined;
  const metrics=client?.diagnostics();
  const started=Boolean(agent.lastOK||metrics?.lastError);
  const updated=(signal,predicate)=>{
    if(!fields.has(signal)) return false;
    const value=good(signal);
    return value===undefined?null:predicate(value);
  };
  const details=(signal)=>items.find(item=>item.tag.signal===signal)?.tag;
  const voltage=details('voltage');
  const charge=details('soc');
  const result=[
    ['PLC_OFFLINE',started?!vehicle.online:null,'Mất kết nối PLC hoặc chưa có phản hồi dùng được.'],
    ['PLC_TIMEOUT',started?timeoutCodes.has(metrics?.lastError):null,'Quá thời gian kết nối hoặc đọc SLMP.'],
    ['RFID_UNKNOWN',!fields.has('rfid')?false:fields.get('rfid').quality==='GOOD'?vehicle.positionUnknown:null,
      'RFID '+(vehicle.currentRfid??'—')+' chưa được ánh xạ trên layout công bố.'],
    ['BATTERY_LOW',updated('soc',value=>number(value)&&value<(charge?.low??25)),'SOC thấp hơn ngưỡng.'],
    ['BATTERY_VOLTAGE',updated('voltage',value=>breached(value,voltage?.low??null,voltage?.high??null)),
      'Điện áp pin nằm ngoài ngưỡng đã cấu hình.'],
    ['MOTOR_OVERLOAD',updated('overload',isOn),'PLC ghi nhận quá tải động cơ.'],
    ['EMERGENCY_STOP',updated('emergencyStop',isOn),'PLC ghi nhận dừng khẩn.'],
    ['RS485_ERROR',updated('rs485Error',isOn),'PLC ghi nhận lỗi truyền thông RS485.'],
    ['PLC_ERROR_CODE',updated('errorCode',isOn),'Mã lỗi PLC: '+(good('errorCode')??'—')+'.'],
    ['HEARTBEAT_TIMEOUT',!fields.has('heartbeat')?false:
      agent.heartbeat&&good('heartbeat')!==undefined?now-agent.heartbeat.at>=config.heartbeatTimeout:null,
      'Giá trị heartbeat PLC không thay đổi trong thời gian đã cấu hình.'],
    ['PLC_DATA',!fields.has('soc')?false:fields.get('soc')?.timestamp&&fields.get('soc').quality!=='STALE'?fields.get('soc').quality==='BAD':null,
      'Giá trị SOC PLC nằm ngoài dải 0–100 hoặc không hợp lệ.']
  ];
  const byId=new Map(vehicle.telemetry.map(item=>[item.id,item]));
  for(const {tag} of items) if((tag.low!==null||tag.high!==null)&&tag.signal!=='voltage'&&
    (tag.signal!=='soc'||tag.high!==null)) {
    const sample=byId.get(tag.id);
    result.push(['TAG_THRESHOLD:'+tag.id,sample?.quality==='GOOD'?breached(Number(sample.value),tag.signal==='soc'?null:tag.low,tag.high):null,
      'Tag '+tag.name+' nằm ngoài ngưỡng đã cấu hình.']);
  }
  return result;
}

export function createJournal(db,options={}) {
  const interval=limits(options.historyInterval,1000,3600000,15000);
  const retention=limits(options.retentionDays,1,3650,30);
  let nextHistory=0,nextRetention=0,open,communication=new Map();
  const lastSamples=new Map();
  async function capture(entries,now) {
    if(!open) {
      const {rows}=await db.query('SELECT factory_id,vehicle_id,code FROM alarm_events WHERE ended_at IS NULL');
      open=new Map(rows.map(row=>[rowKey(row.factory_id,row.vehicle_id,row.code),row]));
    }
    const sources=new Set(),eligible=new Set(),planned=new Map(open),newComm=new Map(communication);
    const starts=[],ends=[],events=[],history=[],sampled=new Map();
    const sampleDue=now>=nextHistory;
    for(const {agent,vehicle} of entries) {
      if(!agent.active||!agent.items.length) continue;
      const vehicleKey=keyFor(vehicle.factory,vehicle.id);
      sources.add(vehicleKey);
      const metrics=agent.client.diagnostics();
      const error=agent.lastFailure;
      const facts=[vehicle.online,Boolean(agent.lastOK||metrics.lastError),error?.code,error?.endCode];
      const prior=communication.get(vehicleKey);
      if(facts[1]&&(!prior||prior[0]!==facts[0])) events.push(
        {factory:vehicle.factory,vehicle:vehicle.id,code:vehicle.online?'CONNECTED':'OFFLINE',end:null});
      if(error&&(!prior||prior[2]!==error.code||prior[3]!==error.endCode||prior[0]!==facts[0])) events.push(
        {factory:vehicle.factory,vehicle:vehicle.id,code:error.code,end:error.endCode??null});
      newComm.set(vehicleKey,facts);
      for(const [code,value,detail] of alarmConditions(agent,vehicle,now)) {
        const key=rowKey(vehicle.factory,vehicle.id,code);
        eligible.add(key);
        if(value===null) continue;
        const row={factory_id:vehicle.factory,vehicle_id:vehicle.id,code,detail};
        if(value===true&&!open.has(key)) {starts.push(row);planned.set(key,row);}
        if(value===false&&open.has(key)) {ends.push(row);planned.delete(key);}
      }
      if(sampleDue) for(const tag of vehicle.telemetry) {
        if(tag.quality!=='GOOD'||tag.timestamp===null||tag.value===null) continue;
        const key=rowKey(vehicle.factory,vehicle.id,tag.id);
        if(lastSamples.get(key)===tag.timestamp) continue;
        history.push({factory:vehicle.factory,vehicle:vehicle.id,tag:tag.id,time:new Date(tag.timestamp).toISOString(),value:Number(tag.value)});
        sampled.set(key,tag.timestamp);
      }
    }
    for(const [key,row] of open) if(!eligible.has(key)&&!ends.some(item=>item===row)) {
      ends.push(row);planned.delete(key);
    }
    for(const key of communication.keys()) {
      if(!sources.has(key)) newComm.delete(key);
    }
    if(starts.length) await db.query(`INSERT INTO alarm_events(factory_id,vehicle_id,code,detail)
      SELECT factory_id,vehicle_id,code,detail FROM jsonb_to_recordset($1) AS p(factory_id text,vehicle_id text,code text,detail text)
      ON CONFLICT(factory_id,vehicle_id,code) WHERE ended_at IS NULL DO NOTHING`,[JSON.stringify(starts)]);
    if(ends.length) await db.query(`UPDATE alarm_events a SET ended_at=now()
      FROM jsonb_to_recordset($1) AS p(factory_id text,vehicle_id text,code text)
      WHERE a.factory_id=p.factory_id AND a.vehicle_id=p.vehicle_id AND a.code=p.code AND a.ended_at IS NULL`,[JSON.stringify(ends)]);
    open=planned;
    if(events.length) await db.query(`INSERT INTO communication_events(factory_id,vehicle_id,code,end_code)
      SELECT factory,vehicle,code,"end" FROM jsonb_to_recordset($1) AS p(factory text,vehicle text,code text,"end" integer)`,[JSON.stringify(events)]);
    communication=newComm;
    if(history.length) await db.query(`INSERT INTO telemetry_history(factory_id,vehicle_id,tag_id,sampled_at,value,quality)
      SELECT factory,vehicle,tag,"time",value,'GOOD' FROM jsonb_to_recordset($1) AS
        p(factory text,vehicle text,tag text,"time" timestamptz,value double precision) ON CONFLICT DO NOTHING`,[JSON.stringify(history)]);
    for(const [key,time] of sampled) lastSamples.set(key,time);
    if(sampleDue) {
      nextHistory=now+interval;
      for(const [key,time] of lastSamples) if(now-time>Math.max(3600000,interval*10)) lastSamples.delete(key);
    }
    if(now>=nextRetention) {
      const cutoff=new Date(now-retention*86400000);
      await db.query('DELETE FROM telemetry_history WHERE sampled_at<$1',[cutoff]);
      await db.query('DELETE FROM communication_events WHERE occurred_at<$1',[cutoff]);
      await db.query('DELETE FROM alarm_events WHERE ended_at<$1',[cutoff]);
      nextRetention=now+3600000;
    }
  }
  return {capture};
}
