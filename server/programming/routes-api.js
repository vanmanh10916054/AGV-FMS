import {createHash} from 'node:crypto';
import {factoryLock,getLayout,transaction} from '../store.js';
import {HttpError,integer,requireInput} from '../validate.js';
import {actions,groups,MAX_STEPS,routeName,validUID} from '../../web/programming/model.js';
import {routeWriteBatches} from '../plc/memory.js';
import {generatePlcPreview,gxPreview} from '../../web/programming/encoder.js';
import {validateRoute} from '../../web/programming/validation.js';
import {allRfids,validRfidId} from './rfid-store.js';
import {auditRoute,listRoutes,readMappings,readRoute,saveDraft} from './routes-store.js';

const previewKey=(route,batches)=>createHash('sha256').update(JSON.stringify([route.id,route.revision,batches])).digest('hex');
const routeId=value=>typeof value==='string'&&/^[1-9]\d{0,17}$/.test(value);
const groupId=value=>typeof value==='string'&&Object.hasOwn(groups,value);
const text=(value,limit)=>typeof value==='string'&&value.length<=limit;
const conflict=message=>{throw new HttpError(409,message);};
async function actual(db,factory,id) {
  requireInput(routeId(id),'Mã tuyến không hợp lệ.');
  const route=await readRoute(db,factory,id);
  if(!route) throw new HttpError(404,'Không tìm thấy tuyến tại nhà máy.');
  return route;
}
function mappingInput(group,body) {
  requireInput(body&&typeof body==='object','Thông số PLC Mapping không hợp lệ.');
  requireInput(body.selectorDevice==null||typeof body.selectorDevice==='string','Thanh ghi chọn tuyến không hợp lệ.');
  const selectorDevice=group==='route'?'D20':body.selectorDevice?.trim().toUpperCase()||null;
  const {wordOrder=null,actionType=null,unused=null,unusedRfid=null,unusedAction=null,termination=null,activeGroupValue=null}=body;
  requireInput((selectorDevice===null||/^D\d{1,8}$/.test(selectorDevice)&&Number(selectorDevice.slice(1))<=0xffffff)&&
    (wordOrder===null||['low-high','high-low'].includes(wordOrder))&&(actionType===null||['UINT16','UINT32'].includes(actionType))&&
    (unused===null||['preserve','value'].includes(unused))&&(termination===null||text(termination,500))&&
    (activeGroupValue===null||integer(activeGroupValue,0,65535)),'Kiểm tra thanh ghi chọn tuyến, kiểu Action và thứ tự word.');
  if(unused==='value') requireInput(validUID(unusedRfid)&&validUID(unusedAction)&&
    actionType!==null&&(actionType!=='UINT16'||unusedAction<=65535),'Cần xác nhận giá trị cho cả hai mảng của bước trống.');
  return {selectorDevice,wordOrder,actionType,unused,unusedRfid:unused==='value'?unusedRfid:null,
    unusedAction:unused==='value'?unusedAction:null,termination:termination?.trim()||null,activeGroupValue};
}
function patchInput(route,body,cards,mapping) {
  requireInput(body&&text(body.name,100)&&body.name.trim()&&text(body.description??'',500)&&
    integer(body.layoutVersion,0,2147483647)&&Array.isArray(body.steps)&&body.steps.length<=MAX_STEPS,
  'Tên, layout hoặc số bước không hợp lệ. Mỗi tuyến tối đa 24 bước.');
  const selectorValue=route.group==='route'?route.number<=60?route.number:null:body.selectorValue??null;
  requireInput(selectorValue===null||integer(selectorValue,0,65535),'Giá trị chọn tuyến vượt UINT16.');
  const members=new Map(cards.map(card=>[card.id,card]));
  const steps=body.steps.map((step,index)=>{
    requireInput(validRfidId(step?.rfidId)&&(step.action==null||integer(step.action,1,14))&&text(step.note??'',500)&&
      (step.pathKey==null||typeof step.pathKey==='string'&&/^(same|[a-f0-9]{16})$/.test(step.pathKey))&&
      (step.sequence===undefined||step.sequence===index+1),'Bước '+(index+1)+' không hợp lệ.');
    const card=members.get(step.rfidId);
    requireInput(card,'RFID của bước '+(index+1)+' không thuộc nhà máy.');
    requireInput(step.uid===undefined||validUID(step.uid),'UID của bước ngoài phạm vi UINT32.');
    return {sequence:index+1,rfidId:card.id,uid:step.uid??card.uid,action:step.action??null,note:step.note??'',pathKey:step.pathKey??null};
  });
  return {name:body.name.trim(),description:body.description??'',layoutVersion:body.layoutVersion,
    selectorDevice:mapping.selectorDevice,selectorValue,steps};
}
async function verifySelector(db,route,selectorValue) {
  if(selectorValue===null) return;
  const {rowCount}=await db.query(`SELECT 1 FROM routes WHERE factory_id=$1 AND group_id=$2
    AND selector_value=$3 AND route_id<>$4`,[route.factory,route.group,selectorValue,route.id]);
  if(rowCount) conflict('Giá trị chọn tuyến đã được dùng trong nhóm.');
}
async function details(db,factory,route) {
  const published=await getLayout(db,factory);
  const cards=await allRfids(db,factory);
  const mappings=await readMappings(db,factory);
  return {published,cards,mapping:mappings[route.group]};
}
const checkRevision=(route,value)=>{
  if(route.revision!==value) conflict('Tuyến đã thay đổi. Tải lại trước khi lưu.');
};

export function registerRoutesApi(api,scope,db,plc,mock) {
  api.get('/f/:f/programming',scope('viewer',async(req,res,factory)=>{
    const [routes,mappings]=await Promise.all([listRoutes(db,factory),readMappings(db,factory)]);
    res.json({routes,groups,actions,mappings});
  }));
  api.get('/f/:f/programming/route/:id',scope('viewer',async(req,res,factory)=>{
    const route=await actual(db,factory,req.params.id);
    if(req.query.view==='published') {
      const {rows:[version]}=await db.query(`SELECT snapshot FROM route_versions
        WHERE factory_id=$1 AND route_id=$2 AND state='published'`,[factory,route.id]);
      if(!version) throw new HttpError(404,'Tuyến chưa được công bố.');
      return res.json(version.snapshot);
    }
    res.json(route);
  }));
  api.put('/f/:f/programming/mapping/:group',scope('engineer',async(req,res,factory)=>{
    const group=req.params.group;
    requireInput(groupId(group),'Nhóm tuyến không hợp lệ.');
    const desired=mappingInput(group,req.body);
    await transaction(db,async client=>{
      await factoryLock(client,factory);
      const current=await readMappings(client,factory);
      requireInput(desired.activeGroupValue===null||!Object.entries(current).some(([key,v])=>
        key!==group&&v.activeGroupValue===desired.activeGroupValue),'Mã nhóm đang chạy phải khác nhau.');
      await client.query(`UPDATE plc_route_mappings SET config=$3,updated_at=now(),updated_by=$4
        WHERE factory_id=$1 AND group_id=$2`,[factory,group,desired,req.user.username]);
      await client.query(`UPDATE routes SET selector_device=$3,updated_at=now() WHERE factory_id=$1 AND group_id=$2`,
        [factory,group,desired.selectorDevice]);
      await auditRoute(client,factory,null,req.user.username,'MAPPING',{group});
    });
    res.json(desired);
  }));
  api.post('/f/:f/programming/route',scope('engineer',async(req,res,factory)=>{
    const {group,number,copyFrom}=req.body??{};
    requireInput(groupId(group)&&integer(number,1,65535),'Nhóm hoặc số tuyến không hợp lệ.');
    const result=await transaction(db,async client=>{
      await factoryLock(client,factory);
      const published=await getLayout(client,factory);
      const mapping=(await readMappings(client,factory))[group];
      const {rows:[row]}=await client.query(`INSERT INTO routes(factory_id,group_id,route_number,name,layout_version,
        selector_device,selector_value,created_by,updated_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$8) RETURNING route_id::text AS id`,
      [factory,group,number,routeName(group,number),published.revision,mapping.selectorDevice,group==='route'&&number<=60?number:null,req.user.username]);
      const route=await actual(client,factory,row.id);
      if(copyFrom) {
        const copy=await actual(client,factory,copyFrom);
        return saveDraft(client,route,{...route,description:copy.description},copy.steps,req.user.username,'COPY');
      }
      await auditRoute(client,factory,row.id,req.user.username,'CREATE');
      return route;
    });
    res.json(result);
  }));
  api.put('/f/:f/programming/route/:id',scope('engineer',async(req,res,factory)=>{
    const result=await transaction(db,async client=>{
      await factoryLock(client,factory);
      const route=await actual(client,factory,req.params.id);
      checkRevision(route,req.body?.revision);
      const {published,cards,mapping}=await details(client,factory,route);
      const input=patchInput(route,req.body,cards,mapping);
      await verifySelector(client,route,input.selectorValue);
      const saved=await saveDraft(client,route,input,input.steps,req.user.username);
      return {route:saved,validation:validateRoute(saved,published.body,published.revision,cards,mapping)};
    });
    res.json(result);
  }));
  api.post('/f/:f/programming/route/:id/validate',scope('viewer',async(req,res,factory)=>{
    const route=await actual(db,factory,req.params.id);
    const {published,cards,mapping}=await details(db,factory,route);
    res.json(validateRoute(route,published.body,published.revision,cards,mapping));
  }));
  api.post('/f/:f/programming/route/:id/publish',scope('route_publish',async(req,res,factory)=>{
    const result=await transaction(db,async client=>{
      await factoryLock(client,factory);
      const route=await actual(client,factory,req.params.id);
      checkRevision(route,req.body?.revision);
      const {published,cards,mapping}=await details(client,factory,route);
      const validation=validateRoute(route,published.body,published.revision,cards,mapping);
      if(!validation.canPublish) conflict(validation.issues.find(problem=>problem.severity==='error').message);
      const version=route.revision+1;
      const snapshot={...route,steps:validation.steps,status:'published',revision:version,publishedVersion:version,
        selectorDevice:mapping.selectorDevice,mapping,edgeIds:validation.edgeIds,geometryPaths:validation.paths};
      await client.query("UPDATE route_versions SET state='archived' WHERE factory_id=$1 AND route_id=$2 AND state='published'",[factory,route.id]);
      await client.query("INSERT INTO route_versions VALUES($1,$2,$3,'published',$4,$5,now())",
        [factory,route.id,version,snapshot,req.user.username]);
      await client.query(`UPDATE routes SET revision=$3,published_version=$3,status='published',updated_by=$4,updated_at=now()
        WHERE factory_id=$1 AND route_id=$2`,[factory,route.id,version,req.user.username]);
      await auditRoute(client,factory,route.id,req.user.username,'PUBLISH',{version});
      return snapshot;
    });
    res.json(result);
  }));
  api.get('/f/:f/programming/route/:id/versions',scope('viewer',async(req,res,factory)=>{
    const route=await actual(db,factory,req.params.id);
    const {rows}=await db.query(`SELECT version,state,author,created_at AS "createdAt" FROM route_versions
      WHERE factory_id=$1 AND route_id=$2 ORDER BY version DESC`,[factory,route.id]);
    res.json(rows);
  }));
  api.post('/f/:f/programming/route/:id/restore/:version',scope('engineer',async(req,res,factory)=>{
    const version=Number(req.params.version);
    requireInput(integer(version,1,2147483647),'Phiên bản không hợp lệ.');
    const result=await transaction(db,async client=>{
      await factoryLock(client,factory);
      const route=await actual(client,factory,req.params.id);
      checkRevision(route,req.body?.revision);
      const {rows:[past]}=await client.query('SELECT snapshot FROM route_versions WHERE factory_id=$1 AND route_id=$2 AND version=$3',
        [factory,route.id,version]);
      if(!past) throw new HttpError(404,'Không tìm thấy phiên bản tuyến.');
      const {cards,mapping}=await details(client,factory,route);
      const input=patchInput(route,past.snapshot,cards,mapping);
      await verifySelector(client,route,input.selectorValue);
      return saveDraft(client,route,input,input.steps,req.user.username,'RESTORE');
    });
    res.json(result);
  }));
  api.post('/f/:f/programming/route/:id/preview',scope('viewer',async(req,res,factory)=>{
    const route=await actual(db,factory,req.params.id);
    const {published,cards,mapping}=await details(db,factory,route);
    const validation=validateRoute(route,published.body,published.revision,cards,mapping);
    let readback;
    if(req.body?.vehicle) {
      const vehicle=req.body.vehicle;
      requireInput(typeof vehicle==='string'&&vehicle.length<=64,'Mã AGV không hợp lệ.');
      try {
        readback=await plc.preview(factory,vehicle,mapping.actionType);
      } catch(error) {
        if(error.status!==429) await auditRoute(db,factory,route.id,req.user.username,'PLC_READ_FAILED',{vehicle,status:error.status??500});
        throw error;
      }
      await auditRoute(db,factory,route.id,req.user.username,'PLC_READBACK',{vehicle,at:readback.at,d20:readback.d20,words:Object.keys(readback.words).length});
    }
    let writePlan;
    try {
      const batches=routeWriteBatches(route,mapping,cards);
      writePlan={key:previewKey(route,[mapping,batches]),revision:route.revision,
        ranges:batches.map(({request:{address,count}})=>'D'+address+(count>1?'–D'+(address+count-1):''))};
    } catch(error) {writePlan={error:error.message};}
    const rows=generatePlcPreview(writePlan.key?route.steps:validation.steps,mapping,readback?.words);
    res.json({rows,gx:gxPreview(rows),validation,mapping,writePlan,readbackAt:readback?.at??null,d20:readback?.d20,
      readKey:readback&&previewKey(route,[req.body.vehicle,mapping,readback.words]),revision:route.revision});
  }));
  api.get('/f/:f/programming/sync-history',scope('engineer',async(req,res,factory)=>{
    const {rows}=await db.query(`SELECT route_id::text AS "routeId",actor,event,details,created_at AS "createdAt"
      FROM route_audit_logs WHERE factory_id=$1 AND event=ANY($2) ORDER BY audit_id DESC LIMIT 150`,
      [factory,['PLC_READBACK','PLC_READ_FAILED','PLC_WRITE_BLOCKED','PLC_DEV_WRITE','PLC_WRITE','PLC_IMPORT','MOCK_TRANSFER']]);
    res.json(rows);
  }));
  api.post('/f/:f/programming/route/:id/write',scope('plc_write',async(req,res,factory)=>{
    const route=await actual(db,factory,req.params.id);
    const {vehicle,confirm,revision}=req.body??{};
    requireInput(confirm===true&&typeof vehicle==='string'&&vehicle.length>0&&vehicle.length<=64,
      'Chọn AGV và xác nhận thao tác ghi tuyến.');
    checkRevision(route,revision);
    const {cards,mapping}=await details(db,factory,route);
    const batches=routeWriteBatches(route,mapping,cards);
    if(req.body.previewKey!==previewKey(route,[mapping,batches])) conflict('Dữ liệu PLC Preview đã thay đổi. Xem trước lại trước khi ghi.');
    const result=await plc.memory(factory,vehicle,{actor:req.user.username,write:true,batches,
      details:{routeId:route.id,revision}});
    await auditRoute(db,factory,route.id,req.user.username,'PLC_WRITE',
      {vehicle,revision,status:result.status,auditId:result.auditId});
    res.json(result);
  }));
  api.post('/f/:f/programming/route/:id/import-plc',scope('engineer',async(req,res,factory)=>{
    const {vehicle,confirm,revision,readKey,count}=req.body??{};
    requireInput(confirm===true&&typeof vehicle==='string'&&vehicle.length>0&&vehicle.length<=64&&integer(count,1,MAX_STEPS),
      'Chọn AGV, số bước và xác nhận tải dữ liệu vào bản nháp.');
    const route=await actual(db,factory,req.params.id);
    checkRevision(route,revision);
    const {mapping}=await details(db,factory,route);
    requireInput(['low-high','high-low'].includes(mapping.wordOrder)&&['UINT16','UINT32'].includes(mapping.actionType),
      'Cần xác nhận Word Order và kiểu Action trước khi tải dữ liệu.');
    const observed=await plc.preview(factory,vehicle,mapping.actionType);
    if(readKey!==previewKey(route,[vehicle,mapping,observed.words])) conflict('Dữ liệu PLC đã đổi. Đọc đối chiếu lại trước khi tải.');
    const result=await transaction(db,async client=>{
      await factoryLock(client,factory);
      const current=await actual(client,factory,route.id);
      checkRevision(current,revision);
      const detailsNow=await details(client,factory,current);
      if(readKey!==previewKey(current,[vehicle,detailsNow.mapping,observed.words])) conflict('Mapping PLC đã thay đổi.');
      const cards=new Map(detailsNow.cards.filter(card=>card.active).map(card=>[card.uid,card]));
      const steps=generatePlcPreview([],mapping,observed.words).slice(0,count).map(row=>{
        const card=cards.get(row.plcRfid);
        requireInput(card&&Number.isInteger(row.plcAction)&&Object.hasOwn(actions,row.plcAction),
          'RFID hoặc Action PLC chưa hợp lệ ở bước '+row.sequence+'.');
        return {sequence:row.sequence,rfidId:card.id,uid:card.uid,action:row.plcAction,note:'',pathKey:null};
      });
      const draft=await saveDraft(client,current,{...current,layoutVersion:detailsNow.published.revision},
        steps,req.user.username,'PLC_IMPORT');
      return draft;
    });
    res.json(result);
  }));
  api.get('/f/:f/programming/audit',scope('engineer',async(req,res,factory)=>{
    const {rows}=await db.query(`SELECT audit_id::text AS id,route_id::text AS "routeId",actor,event,details,created_at AS "createdAt"
      FROM route_audit_logs WHERE factory_id=$1 ORDER BY audit_id DESC LIMIT 150`,[factory]);
    res.json(rows);
  }));
  if(mock) api.post('/f/:f/programming/route/:id/mock-transfer',scope('route_publish',async(req,res,factory)=>{
    const result=await transaction(db,async client=>{
      const settings=await factoryLock(client,factory);
      if(settings.mode!=='simulation') conflict('Chỉ thử truyền trên Mock khi nhà máy ở Simulation.');
      const route=await actual(client,factory,req.params.id);
      checkRevision(route,req.body?.revision);
      const {rows:[version]}=await client.query(`SELECT snapshot FROM route_versions WHERE factory_id=$1 AND route_id=$2
        AND version=$3 AND state='published'`,[factory,route.id,route.publishedVersion]);
      if(!version||route.status!=='published'||route.revision!==route.publishedVersion) conflict('Cần lưu và công bố đúng phiên bản trước khi thử Mock.');
      const current=await getLayout(client,factory);
      if(version.snapshot.layoutVersion!==current.revision) conflict('Phiên bản layout đã thay đổi. Công bố lại tuyến sau khi kiểm tra.');
      const result=await mock.transfer(factory,version.snapshot,req.body?.scenario??'ok');
      await auditRoute(client,factory,route.id,req.user.username,'MOCK_TRANSFER',{version:route.publishedVersion,status:result.status});
      return result;
    });
    res.json(result);
  }));
}
