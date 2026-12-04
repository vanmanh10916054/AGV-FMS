import {transaction} from '../store.js';
import {HttpError,requireInput} from '../validate.js';
import {parseDevice} from '../slmp.js';
import {routeWriteBatches,writeRanges} from './memory.js';
import {allRfids} from '../programming/rfid-store.js';
import {ACTION_START,RFID_START} from '../../web/programming/encoder.js';
import {MAX_STEPS} from '../../web/programming/model.js';
import {validateRoute} from '../../web/programming/validation.js';
import {readRoute} from '../programming/routes-store.js';

export const routeSelector={family:'D',mode:'word',address:20,count:1};
const signalNames=['request','busy','done','error'];
const problem=(code,message)=>Object.assign(new Error(message),{code});
const bitRequest=address=>({...parseDevice(address),count:1});
const withConnection={connectedOnly:true};
export function hasRouteHandshake(config) {
  const addresses=signalNames.map(name=>config.autoRoute?.[name]);
  try {
    const bits=addresses.map(address=>parseDevice(address));
    return bits.every(bit=>bit.family==='M')&&new Set(bits.map(bit=>bit.address)).size===signalNames.length;
  } catch {return false;}
}
function benchWithoutHandshake(config) {
  return config.autoRoute?.isolatedBench===true&&signalNames.every(name=>!config.autoRoute[name]);
}
export const hasAutomaticRoute=config=>hasRouteHandshake(config)||benchWithoutHandshake(config);
export const endpointInUse="config->>'mode'='read-write' AND config->>'host'=$1 AND (config->>'port')::integer=$2 AND "+
  "(config->'autoRoute'->'isolatedBench'='true'::jsonb OR ("+
  signalNames.map(name=>"COALESCE(config->'autoRoute'->>'"+name+"','')<>''").join(' AND ')+"))";

export function conflictsWithAutomaticRoute(batches,signals) {
  const reservedBits=signalNames.filter(name=>signals[name]).map(name=>bitRequest(signals[name]).address);
  return batches.some(({request:{family,address,count}})=>{
    const last=address+count-1;
    const overlaps=(start,end)=>address<=end&&last>=start;
    return family==='D'&&(overlaps(20,20)||overlaps(RFID_START,RFID_START+47)||overlaps(ACTION_START,ACTION_START+47))||
      family==='M'&&reservedBits.some(bit=>overlaps(bit,bit));
  });
}

export function autoRouteInput(input,config) {
  if(input===undefined||input===null) return null;
  requireInput(input&&typeof input==='object'&&!Array.isArray(input),
    'Cấu hình tự động cấp tuyến không hợp lệ.');
  const signals={};
  for(const name of signalNames) {
    const value=input[name]??'';
    requireInput(typeof value==='string','Handshake phải dùng địa chỉ bit M.');
    const address=value.trim().toUpperCase();
    if(address) {
      let device;
      try {device=parseDevice(address);} catch {}
      requireInput(device?.family==='M','Handshake phải dùng địa chỉ bit M hợp lệ.');
      signals[name]=device.text;
    } else signals[name]='';
  }
  const addresses=Object.values(signals).filter(Boolean);
  requireInput(input.isolatedBench===undefined||typeof input.isolatedBench==='boolean','Xác nhận PLC độc lập không hợp lệ.');
  if(input.isolatedBench) {
    requireInput(!addresses.length||addresses.length===signalNames.length,'Để trống toàn bộ handshake hoặc nhập đủ bốn bit đã xác nhận.');
    signals.isolatedBench=true;
  }
  requireInput(new Set(addresses).size===addresses.length,'Các bit M handshake phải khác nhau.');
  if(config.mode==='read-write'&&addresses.length===signalNames.length) {
    const ranges=writeRanges(config.writeRegions);
    requireInput(['busy','done','error'].every(name=>covers(ranges,bitRequest(signals[name]))),
      'Vùng ghi đã xác nhận phải bao gồm các bit Busy, Done và Error.');
  }
  if(config.mode==='read-write'&&signals.isolatedBench&&!addresses.length) {
    const ranges=writeRanges(config.writeRegions);
    requireInput([RFID_START,ACTION_START].every(address=>covers(ranges,{family:'D',address,count:MAX_STEPS*2})),
      'Xác nhận đủ vùng RFID D1002–D1049 và Action D1052–D1099 cho PLC bàn thử độc lập.');
  }
  return addresses.length||signals.isolatedBench?signals:null;
}

function covers(ranges,{family,address,count}) {
  return Array.from({length:count},(_,offset)=>address+offset)
    .every(point=>ranges.some(range=>range.family===family&&point>=range.start&&point<=range.end));
}

export async function migrateRouteTransfers(db) {
  await db.query(`CREATE TABLE IF NOT EXISTS plc_route_transfer_latches (
    factory text NOT NULL, vehicle text NOT NULL, d20 integer NOT NULL CHECK(d20 BETWEEN 0 AND 65535),
    details jsonb NOT NULL, PRIMARY KEY(factory,vehicle), FOREIGN KEY(factory,vehicle) REFERENCES vehicles(factory,id)
  );
  CREATE TABLE IF NOT EXISTS plc_route_transfer_history (
    id bigserial PRIMARY KEY, factory text NOT NULL, vehicle text NOT NULL, details jsonb NOT NULL,
    occurred_at timestamptz NOT NULL DEFAULT now(), FOREIGN KEY(factory,vehicle) REFERENCES vehicles(factory,id)
  );
  CREATE INDEX IF NOT EXISTS plc_route_transfer_history_factory ON plc_route_transfer_history(factory,id DESC)`);
  await transaction(db,async client=>{
    const {rows}=await client.query(`UPDATE plc_route_transfer_latches
      SET details=details || '{"phase":"failed","error":"Backend đã dừng trong khi truyền. Kiểm tra PLC trước khi yêu cầu lại.","code":"INTERRUPTED"}'
      WHERE details->>'phase'='preparing' RETURNING factory,vehicle,details`);
    for(const row of rows) await logTransfer(client,row.factory,row.vehicle,row.details);
  });
}

const logTransfer=(db,factory,vehicle,details)=>db.query(
  'INSERT INTO plc_route_transfer_history(factory,vehicle,details) VALUES($1,$2,$3)',[factory,vehicle,details]);

async function claim(db,factory,vehicle,d20,details,repair=false) {
  return (await db.query(`INSERT INTO plc_route_transfer_latches(factory,vehicle,d20,details) VALUES($1,$2,$3,$4)
    ON CONFLICT(factory,vehicle) DO UPDATE SET d20=EXCLUDED.d20,details=EXCLUDED.details
    WHERE plc_route_transfer_latches.d20 IS DISTINCT FROM EXCLUDED.d20 OR
      ($5::boolean AND (plc_route_transfer_latches.details->>'phase'='success' OR
        (plc_route_transfer_latches.details->>'phase'='failed' AND
          (EXCLUDED.details->>'version')::int>(plc_route_transfer_latches.details->>'version')::int))) RETURNING d20`,[factory,vehicle,d20,details,repair])).rowCount>0;
}

async function plan(db,factory,d20,isolatedBench) {
  if(!Number.isInteger(d20)||d20<1||d20>60) return {phase:'invalid',code:'INVALID_ROUTE',error:'D20 nằm ngoài phạm vi Route 01–60.'};
  const {rows:[saved]}=await db.query(`SELECT r.route_id::text AS id,r.name,r.revision AS draft_revision,rv.version,rv.snapshot,l.revision,
    CASE WHEN rv.snapshot IS NOT NULL AND NOT (rv.snapshot ? 'geometryPositions') THEN l.body END AS layout,m.config AS mapping,
    (SELECT count(*)::int FROM route_steps s WHERE s.factory_id=r.factory_id AND s.route_id=r.route_id) AS steps
    FROM routes r LEFT JOIN route_versions rv ON rv.factory_id=r.factory_id AND rv.route_id=r.route_id AND rv.state='published'
    JOIN layouts l ON l.factory=r.factory_id
    LEFT JOIN plc_route_mappings m ON m.factory_id=r.factory_id AND m.group_id=r.group_id
    WHERE r.factory_id=$1 AND r.group_id='route' AND r.route_number=$2 AND r.status<>'archived'`,[factory,d20]);
  if(!saved) return {phase:'missing',code:'ROUTE_NOT_FOUND',error:'Không tìm thấy Route tại nhà máy của AGV.'};
  const route=saved.snapshot,mapping=saved.mapping;
  const details={routeId:saved.id,route:route?.name??saved.name,version:saved.version,
    draftRevision:saved.draft_revision,steps:route?.steps?.length??saved.steps};
  const blocked=(code,error,phase='invalid')=>({details,code,error,phase});
  if(!route) {
    const draft=await readRoute(db,factory,saved.id);
    const check=draft&&validateRoute(draft,null,saved.revision,await allRfids(db,factory),mapping??{},{payloadOnly:true});
    const errors=[...new Set((check?.issues??[]).filter(issue=>issue.severity==='error').map(issue=>
      (issue.step?'Bước '+issue.step+' · ':'')+issue.message))];
    return blocked('NO_VALID_ROUTE',errors.length?errors.join(' '):'Bản nháp chưa có phiên bản hợp lệ. Mở Lập trình tuyến và chọn Lưu tuyến.');
  }
  if(!mapping||!['low-high','high-low'].includes(mapping.wordOrder)||!['UINT16','UINT32'].includes(mapping.actionType)||
    !mapping.termination||route.steps.length<MAX_STEPS&&mapping.unused!=='value') {
    return blocked('MAPPING_UNCONFIRMED','Cần xác nhận Word Order, kiểu Action và dữ liệu kết thúc của các bước trống.','unconfirmed');
  }
  const mappingKeys=['wordOrder','actionType','unused','unusedRfid','unusedAction','termination'];
  if(route.layoutVersion!==saved.revision||mappingKeys.some(field=>route.mapping?.[field]!==mapping[field])) {
    return blocked('ROUTE_OUTDATED','Layout hoặc PLC Mapping đã đổi. Kiểm tra và lưu lại tuyến.');
  }
  try {
    const cards=await allRfids(db,factory),batches=routeWriteBatches(route,mapping,cards);
    if(!isolatedBench) {
      const byId=new Map(cards.map(card=>[card.id,card]));
      const geometryVerified=Array.isArray(route.geometryPositions)?route.geometryVerified===true&&route.geometryPositions.every(position=>{
        const card=byId.get(position.id);
        return card&&card.x===position.x&&card.y===position.y&&card.nodeId===position.nodeId;
      }):validateRoute(route,saved.layout,saved.revision,cards,mapping).geometryVerified;
      if(!geometryVerified) return blocked('GEOMETRY_UNCONFIRMED','Cần xác nhận đường đi thực tế trước khi cấp tuyến cho AGV.','unconfirmed');
    }
    return {details,batches};
  } catch(error) {
    if(!error.status) throw error;
    return blocked('ROUTE_INVALID',error.message);
  }
}

export async function transferRequestedRoute(db,agent,d20,live) {
  const {factory,id}=agent.row,{config,client}=agent;
  const connection=client.diagnostics().connections,generation=agent.catalogGeneration??0;
  if(agent.observation?.d20===d20&&agent.observation.connection===connection&&agent.observation.generation===generation&&
    Date.now()<agent.observation.nextCheck) return;
  agent.observation={d20,connection,generation,nextCheck:Date.now()+2000};
  const show=(phase,details={})=>{agent.transferView={d20,phase,...details};};
  const terminal=()=>{agent.observation.nextCheck=Infinity;};
  const previous=agent.transfer?.d20===d20?agent.transfer:null;
  if(d20===0) {
    const waiting={phase:'waiting',d20};
    if(agent.transfer?.d20>0) await claim(db,factory,id,d20,waiting);
    agent.transfer=waiting;
    show(config.mode==='read-write'?'waiting':'read-only');
    terminal();
    return;
  }

  show('received');
  const planned=await plan(db,factory,d20,config.autoRoute?.isolatedBench===true);
  const {details,batches}=planned;
  if(config.mode!=='read-write') {
    show('read-only',{...details,error:'AGV đang ở Real Read Only.'});
    return;
  }
  if(!batches) {
    show(planned.phase,{...details,code:planned.code,error:planned.error});
    return;
  }
  const signals=config.autoRoute;
  const bench=benchWithoutHandshake(config),handshake=hasRouteHandshake(config);
  const readBit=async name=>(await client.read(bitRequest(signals[name]),withConnection))[0];
  const writeBit=(name,value)=>client.write(bitRequest(signals[name]),[value]);
  const readSelector=async()=>(await client.read(routeSelector,withConnection))[0];
  const assertLive=()=>{
    if(!live()) throw problem('CONNECTION_CHANGED','Kết nối hoặc cấu hình AGV đã thay đổi.');
    if((agent.catalogGeneration??0)!==generation) throw problem('ROUTE_CHANGED','Tuyến hoặc dữ liệu RFID đã thay đổi khi đang truyền.');
  };
  const assertSelector=async()=>{
    assertLive();
    if(await readSelector()!==d20) throw problem('REQUEST_CHANGED','D20 đã thay đổi trong khi truyền.');
    assertLive();
  };
  const assertRequest=async()=>{
    await assertSelector();
    if(await readBit('request')!==1) throw problem('REQUEST_CHANGED','Tín hiệu Request đã thay đổi trong khi truyền.');
    assertLive();
  };
  async function matches(check) {
    let identical=true;
    for(const start of [RFID_START,ACTION_START]) {
      const group=batches.filter(({request})=>start===RFID_START?request.address<ACTION_START:request.address>=ACTION_START);
      if(!group.length) continue;
      const count=Math.max(...group.map(({request})=>request.address+request.count-start));
      await check();
      const observed=await client.read({family:'D',mode:'word',address:start,count},withConnection);
      if(group.some(({request,values})=>values.some((word,index)=>word!==observed[request.address-start+index]))) identical=false;
    }
    await check();
    return identical;
  }

  show('verifying',details);
  const identical=await matches(assertSelector);
  const retryAfterSave=previous?.phase==='failed'&&details.version>previous.version;
  if(identical&&previous&&!retryAfterSave) {
    show('matched',{...previous,...details,phase:'matched',error:null,code:null,endCode:0,readback:'matched'});
    terminal();
    return;
  }
  if(previous&&previous.phase!=='success'&&!retryAfterSave) {
    show('failed',{...previous,...details,phase:'failed'});
    terminal();
    return;
  }
  const ranges=writeRanges(config.writeRegions??'');
  const authorized=bench?[RFID_START,ACTION_START].every(address=>covers(ranges,{family:'D',address,count:MAX_STEPS*2})):
    handshake&&['busy','done','error'].every(name=>covers(ranges,bitRequest(signals[name])));
  if(!authorized||!batches.every(batch=>covers(ranges,batch.request))) {
    show('unconfirmed',{...details,identical,error:(identical?'Dữ liệu PLC đã khớp. ':'')+(bench?
      'Cần xác nhận toàn bộ hai vùng ghi RFID và Action trên PLC bàn thử.':
      'Cần xác nhận bốn bit handshake và vùng ghi RFID/Action cho AGV.')});
    return;
  }
  const repair=Boolean(previous);
  if(handshake&&(!await readBit('request')||await readSelector()!==d20||await readBit('busy')!==0||
    await readBit('done')!==0||await readBit('error')!==0)) {
    show('waiting-request',{...details,error:'PLC cần Request=1 và Busy, Done, Error đều bằng 0 trước khi cấp tuyến.'});
    return;
  }
  const started=Date.now();
  const check=bench?assertSelector:assertRequest;
  let state={...details,phase:'preparing',d20,transport:bench?'isolated-bench':'handshake',startedAt:new Date(started).toISOString()};
  if(!await claim(db,factory,id,d20,state,repair)) return;
  agent.transfer=state;
  agent.transferView=state;
  const phase=name=>{state={...state,phase:name};agent.transferView=state;};
  let signaling=false,doneSent=false,readback,writtenWords=0;
  try {
    await check();
    if(handshake) {
      signaling=true;
      await writeBit('done',0);
      await assertRequest();await writeBit('error',0);
      await assertRequest();await writeBit('busy',1);
      if(await readBit('done')!==0||await readBit('busy')!==1) {
        throw problem('HANDSHAKE_READBACK','PLC không xác nhận Done=0 và Busy=1.');
      }
    }
    if(!identical) for(const {request,values} of batches) {
      phase(request.address<ACTION_START?'writing-rfid':'writing-action');
      await check();
      await client.write(request,values);
      writtenWords+=values.length;
    }
    phase('verifying');
    readback=await matches(check)?'matched':'mismatch';
    if(readback!=='matched') throw problem('READBACK_MISMATCH','Dữ liệu PLC đọc lại không khớp.');
    if(handshake) {
      await assertRequest();await writeBit('busy',0);
      await assertRequest();
      doneSent=true;
      await writeBit('done',1);
    }
    state={...state,phase:'success',endCode:0,skippedPayload:identical};
  } catch(error) {
    const endCode=error.endCode??null;
    if(signaling&&!doneSent&&live()&&client.connected) {
      try {
        await writeBit('done',0);
        if(await readSelector()===d20&&await readBit('request')===1) await writeBit('error',1);
        await writeBit('busy',0);
      } catch {}
    }
    state={...state,phase:'failed',code:error.code??'TRANSFER_FAILED',endCode,
      error:error.status||error.code?error.message:'Không hoàn tất được việc cấp tuyến.'};
  }
  state={...state,readback,writtenWords,durationMs:Date.now()-started,finishedAt:new Date().toISOString()};
  agent.transfer=state;
  agent.transferView=state;
  terminal();
  await transaction(db,async client=>{
    await client.query('UPDATE plc_route_transfer_latches SET details=$4 WHERE factory=$1 AND vehicle=$2 AND d20=$3',
      [factory,id,d20,state]);
    await logTransfer(client,factory,id,state);
  });
}
