import {isDeepStrictEqual} from 'node:util';
import {autoRouteInput,endpointInUse,hasAutomaticRoute} from './route-transfer.js';
import {can,factoryLock,transaction} from '../store.js';
import {HttpError,identifier,requireInput} from '../validate.js';
import {connectionInput,decodeTag,requireEndpoint,tagInput} from './config.js';
import {putConnection,putTag} from './store.js';
import {memoryRequest} from './memory.js';
import {auditEndpointChange} from './allowlist.js';

const missing=message=>{throw new HttpError(404,message);};
async function checkVehicle(client,factory,id) {
  if(!identifier(id)||!(await client.query('SELECT 1 FROM vehicles WHERE factory=$1 AND id=$2',[factory,id])).rowCount) {
    missing('Không tìm thấy AGV tại nhà máy.');
  }
}
function checkTags(tags) {
  const ids=new Set();
  const signals=new Set();
  requireInput(tags.length<=128,'Mỗi AGV hỗ trợ tối đa 128 tag.');
  for(const tag of tags) {
    requireInput(!ids.has(tag.id),'Mã tag phải duy nhất.');
    ids.add(tag.id);
    if(tag.enabled&&tag.signal!=='custom') {
      requireInput(!signals.has(tag.signal),'Mỗi tín hiệu telemetry chỉ được gán một tag đang bật.');
      signals.add(tag.signal);
    }
  }
}
const readTags=async(client,factory,id)=>(await client.query(`SELECT config FROM plc_tags
  WHERE factory_id=$1 AND vehicle_id=$2 ORDER BY tag_id`,[factory,id])).rows.map(row=>row.config);

export function registerPlcApi(api,scope,db,service) {
  const manager=action=>scope('plc_config',action);

  api.get('/f/:f/plc/connections',manager(async(req,res,factory)=>{
    const {rows}=await db.query(`SELECT v.id,v.name,v.initial_node,c.config,c.updated_at
      FROM vehicles v LEFT JOIN plc_connections c ON c.factory_id=v.factory AND c.vehicle_id=v.id
      WHERE v.factory=$1 ORDER BY v.id`,[factory]);
    res.json(rows.map(row=>({...row,approved:Boolean(row.config&&service.allows(row.config.host,row.config.port,factory,row.id))})));
  }));
  api.put('/f/:f/plc/connections/:id',manager(async(req,res,factory)=>{
    const config=connectionInput(req.body);
    if(service.readable(config)) requireEndpoint(service.allows,config);
    await transaction(db,async client=>{
      await factoryLock(client,factory);
      await checkVehicle(client,factory,req.params.id);
      const {rows:[old]}=await client.query('SELECT config FROM plc_connections WHERE factory_id=$1 AND vehicle_id=$2',[factory,req.params.id]);
      const actual=old?.config;
      for(const key of ['writeRegions','handshakeAddress','handshakeValue','autoRoute']) {
        if(req.body[key]===undefined&&old?.config?.[key]!==undefined) config[key]=old.config[key];
        const fallback=key==='autoRoute'?null:key==='handshakeValue'?0:'';
        const previous=key==='autoRoute'?autoRouteInput(actual?.autoRoute,{...actual,mode:'read-only'}):actual?.[key]??fallback;
        const next=key==='autoRoute'?autoRouteInput(config.autoRoute,{...config,mode:'read-only'}):config[key];
        if(!isDeepStrictEqual(next,previous)&&!can(req.user,factory,'plc_write')) {
          throw new HttpError(403,'Cần quyền ghi PLC để thay đổi vùng ghi và handshake.');
        }
      }
      config.autoRoute=autoRouteInput(config.autoRoute,config);
      if(actual&&hasAutomaticRoute(actual)&&hasAutomaticRoute(config)&&
        ['host','port','network','pc','moduleIo','station'].some(key=>config[key]!==actual[key])) {
        throw new HttpError(409,'Tắt cấu hình cấp tuyến hiện tại trước khi chuyển endpoint hoặc định tuyến PLC.');
      }
      if(config.mode==='read-write'&&hasAutomaticRoute(config)) {
        if((actual?.mode!=='read-write'||!actual.enabled&&config.enabled)&&!can(req.user,factory,'plc_write')) {
          throw new HttpError(403,'Cần quyền ghi PLC để kích hoạt kết nối đã cấu hình cấp tuyến.');
        }
        await client.query('SELECT pg_advisory_xact_lock(24629,20)');
        const duplicate=await client.query(`SELECT 1 FROM plc_connections WHERE ${endpointInUse}
          AND (factory_id,vehicle_id)<>($3,$4) LIMIT 1`,[config.host,config.port,factory,req.params.id]);
        if(duplicate.rowCount) throw new HttpError(409,'Endpoint đã được một AGV khác dùng để tự cấp tuyến.');
      }
      await putConnection(client,factory,req.params.id,config);
      await auditEndpointChange(client,factory,req.params.id,req.user.username,old?.config,{...config,event:'connection'});
    });
    service.changed?.(factory,req.params.id);
    res.sendStatus(204);
  }));
  api.delete('/f/:f/plc/connections/:id',manager(async(req,res,factory)=>{
    await transaction(db,async client=>{
      await factoryLock(client,factory);
      await checkVehicle(client,factory,req.params.id);
      const {rows:[old]}=await client.query('DELETE FROM plc_connections WHERE factory_id=$1 AND vehicle_id=$2 RETURNING config',[factory,req.params.id]);
      // Prevent removal from reviving a legacy connection on older clients.
      await client.query('UPDATE vehicles SET plc=NULL WHERE factory=$1 AND id=$2',[factory,req.params.id]);
      if(old) await auditEndpointChange(client,factory,req.params.id,req.user.username,old.config,
        {event:'delete-connection',host:old.config.host,port:old.config.port,enabled:false});
    });
    service.changed?.(factory,req.params.id);
    res.sendStatus(204);
  }));
  api.post('/f/:f/plc/connections/:id/test',manager(async(req,res,factory)=>{
    const {id}=req.params;
    const {rows:[row]}=await db.query('SELECT config FROM plc_connections WHERE factory_id=$1 AND vehicle_id=$2',[factory,id]);
    if(!row) missing('Cần lưu cấu hình kết nối trước khi thử.');
    requireEndpoint((host,port)=>service.allows(host,port,factory,id),row.config);
    res.json(await service.test(factory,id,row.config,req.query.protocol==='tcp'));
  }));
  api.post('/f/:f/plc/connections/:id/:operation',manager(async(req,res,factory)=>{
    const {id,operation}=req.params;
    if(!['connect','disconnect','reconnect'].includes(operation)) missing('Không tìm thấy thao tác kết nối.');
    await transaction(db,async client=>{
      await factoryLock(client,factory);
      const {rows:[row]}=await client.query('SELECT config FROM plc_connections WHERE factory_id=$1 AND vehicle_id=$2',[factory,id]);
      if(!row) missing('Cần lưu cấu hình kết nối trước.');
      if(operation!=='disconnect') {
        if(row.config.mode==='read-write'&&hasAutomaticRoute(row.config)&&!can(req.user,factory,'plc_write')) {
          throw new HttpError(403,'Cần quyền ghi PLC để kết nối AGV đang tự cấp tuyến.');
        }
        if(!service.readable(row.config)) throw new HttpError(409,'Cần chọn chế độ PLC thật phù hợp.');
        requireEndpoint((host,port)=>service.allows(host,port,factory,id),row.config);
      }
      if(operation!=='reconnect'||!row.config.enabled)
        await putConnection(client,factory,id,{...row.config,enabled:operation!=='disconnect'});
      await auditEndpointChange(client,factory,id,req.user.username,row.config,
        {...row.config,enabled:operation!=='disconnect',event:operation});
    });
    service.changed(factory,id);
    res.sendStatus(204);
  }));
  api.get('/f/:f/plc/route-transfers',scope('viewer',async(_req,res,factory)=>{
    const {rows}=await db.query(`SELECT vehicle,details,occurred_at AS "occurredAt" FROM plc_route_transfer_history
      WHERE factory=$1 ORDER BY id DESC LIMIT 100`,[factory]);
    res.json(rows);
  }));

  api.post('/f/:f/plc/memory/:id/read',manager(async(req,res,factory)=>{
    const {request,type,wordOrder,wordsPerValue}=memoryRequest(req.body);
    const result=await service.memory(factory,req.params.id,{batches:[{request}]});
    const words=result.entries[0].before;
    if(words) {
      result.values=Array.from({length:words.length/wordsPerValue},(_,index)=>{
        const offset=index*wordsPerValue;
        const raw=words.slice(offset,offset+wordsPerValue);
        return {address:request.family+(request.address+offset).toString(['X','Y'].includes(request.family)?8:10),
          value:decodeTag({type,wordOrder,scale:1,offset:0},request,words,offset),
          hex:raw.map(value=>value.toString(16).toUpperCase().padStart(4,'0')).join(' ')};
      });
      result.value=result.values[0]?.value;
    }
    res.json(result);
  }));
  api.post('/f/:f/plc/memory/:id/write',scope('plc_write',async(req,res,factory)=>{
    requireInput(req.body?.confirm===true,'Cần xác nhận thao tác ghi.');
    res.json(await service.memory(factory,req.params.id,{
      actor:req.user.username,write:true,batches:[memoryRequest(req.body,true)]
    }));
  }));
  api.post('/f/:f/plc/tags/:id/:tag/write',scope('plc_write',async(req,res,factory)=>{
    requireInput(req.body?.confirm===true,'Cần xác nhận thao tác ghi.');
    const tag=(await readTags(db,factory,req.params.id)).find(item=>item.id===req.params.tag);
    if(!tag?.enabled||tag.access!=='read-write') throw new HttpError(403,'Tag chưa được cấu hình cho phép ghi.');
    const batch=memoryRequest({...tag,value:req.body.value},true);
    res.json(await service.memory(factory,req.params.id,{actor:req.user.username,write:true,batches:[batch],
      details:{tagId:tag.id}}));
  }));
  api.get('/f/:f/plc/memory-history',scope('plc_write',async(req,res,factory)=>{
    const {rows}=await db.query(`SELECT id,vehicle,actor,changed_at AS "createdAt",current AS details
      FROM plc_endpoint_audit WHERE factory=$1 AND current->>'event' IN ('dev-memory-write','memory-write')
      ORDER BY id DESC LIMIT 100`,[factory]);
    res.json(rows);
  }));

  api.get('/f/:f/plc/tags/:id',manager(async(req,res,factory)=>{
    await checkVehicle(db,factory,req.params.id);
    res.json(await readTags(db,factory,req.params.id));
  }));
  api.put('/f/:f/plc/tags/:id/:tag',manager(async(req,res,factory)=>{
    const tag=tagInput(req.body,req.params.tag);
    await transaction(db,async client=>{
      await factoryLock(client,factory);
      await checkVehicle(client,factory,req.params.id);
      checkTags([...(await readTags(client,factory,req.params.id)).filter(item=>item.id!==tag.id),tag]);
      await putTag(client,factory,req.params.id,tag);
    });
    service.changed?.(factory,req.params.id,false);
    res.sendStatus(204);
  }));
  api.delete('/f/:f/plc/tags/:id/:tag',manager(async(req,res,factory)=>{
    await transaction(db,async client=>{
      await factoryLock(client,factory);
      await checkVehicle(client,factory,req.params.id);
      await client.query('DELETE FROM plc_tags WHERE factory_id=$1 AND vehicle_id=$2 AND tag_id=$3',[factory,req.params.id,req.params.tag]);
    });
    service.changed?.(factory,req.params.id,false);
    res.sendStatus(204);
  }));

  api.get('/f/:f/plc/templates',manager(async(req,res,factory)=>{
    const {rows}=await db.query('SELECT template_id AS id,name,tags,updated_at FROM plc_tag_templates WHERE factory_id=$1 ORDER BY template_id',[factory]);
    res.json(rows);
  }));
  api.put('/f/:f/plc/templates/:template',manager(async(req,res,factory)=>{
    const {template}=req.params;
    const {name,tags}=req.body??{};
    requireInput(identifier(template)&&typeof name==='string'&&name.trim().length>0&&name.length<=100&&
      Array.isArray(tags)&&tags.length>0&&tags.length<=128,'Mẫu cần tên, mã và ít nhất một tag.');
    const prepared=tags.map(tag=>tagInput(tag,tag?.id));
    checkTags(prepared);
    await db.query(`INSERT INTO plc_tag_templates(factory_id,template_id,name,tags) VALUES($1,$2,$3,$4)
      ON CONFLICT(factory_id,template_id) DO UPDATE SET name=EXCLUDED.name,tags=EXCLUDED.tags,updated_at=now()`,
    [factory,template,name.trim(),JSON.stringify(prepared)]);
    res.sendStatus(204);
  }));
  api.delete('/f/:f/plc/templates/:template',manager(async(req,res,factory)=>{
    await db.query('DELETE FROM plc_tag_templates WHERE factory_id=$1 AND template_id=$2',[factory,req.params.template]);
    res.sendStatus(204);
  }));
  api.post('/f/:f/plc/templates/:template/apply',manager(async(req,res,factory)=>{
    const ids=req.body?.vehicles;
    requireInput(Array.isArray(ids)&&ids.length>0&&ids.length<=80&&ids.every(identifier)&&new Set(ids).size===ids.length,
      'Chọn tối đa 80 AGV tại nhà máy.');
    await transaction(db,async client=>{
      await factoryLock(client,factory);
      const {rows:[template]}=await client.query('SELECT tags FROM plc_tag_templates WHERE factory_id=$1 AND template_id=$2',
        [factory,req.params.template]);
      if(!template) missing('Không tìm thấy mẫu tag.');
      const keys=new Set(template.tags.map(tag=>tag.id));
      for(const id of ids) {
        await checkVehicle(client,factory,id);
        checkTags([...(await readTags(client,factory,id)).filter(tag=>!keys.has(tag.id)),...template.tags]);
        for(const tag of template.tags) await putTag(client,factory,id,tag);
      }
    });
    for(const id of ids) service.changed?.(factory,id,false);
    res.sendStatus(204);
  }));
}
