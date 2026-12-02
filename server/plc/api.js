import {factoryLock,transaction} from '../store.js';
import {HttpError,identifier,requireInput} from '../validate.js';
import {connectionInput,isStandaloneReal,requireEndpoint,tagInput} from './config.js';
import {putConnection,putTag} from './store.js';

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
    res.json(rows.map(row=>({...row,approved:Boolean(row.config&&service.allows(row.config.host,row.config.port))})));
  }));
  api.put('/f/:f/plc/connections/:id',manager(async(req,res,factory)=>{
    const config=connectionInput(req.body);
    requireEndpoint(service.allows,config);
    await transaction(db,async client=>{
      await factoryLock(client,factory);
      await checkVehicle(client,factory,req.params.id);
      if(isStandaloneReal(config)) {
        const {rowCount}=await client.query(`SELECT 1 FROM tasks WHERE factory=$1 AND
          (status='simulated_assigned' AND assignment->>'vehicle'=$2 OR status='queued' AND vehicle=$2) LIMIT 1`,[factory,req.params.id]);
        if(rowCount) throw new HttpError(409,'Hoàn tất hoặc hủy nhiệm vụ mô phỏng của AGV trước khi chuyển sang PLC thật.');
      }
      await putConnection(client,factory,req.params.id,config);
    });
    service.changed?.(factory,req.params.id);
    res.sendStatus(204);
  }));
  api.delete('/f/:f/plc/connections/:id',manager(async(req,res,factory)=>{
    await transaction(db,async client=>{
      await factoryLock(client,factory);
      await checkVehicle(client,factory,req.params.id);
      await client.query('DELETE FROM plc_connections WHERE factory_id=$1 AND vehicle_id=$2',[factory,req.params.id]);
      // Prevent removal from reviving a legacy connection on older clients.
      await client.query('UPDATE vehicles SET plc=NULL WHERE factory=$1 AND id=$2',[factory,req.params.id]);
    });
    service.changed?.(factory,req.params.id);
    res.sendStatus(204);
  }));
  api.post('/f/:f/plc/connections/:id/test',manager(async(req,res,factory)=>{
    const {id}=req.params;
    const {rows:[row]}=await db.query('SELECT config FROM plc_connections WHERE factory_id=$1 AND vehicle_id=$2',[factory,id]);
    if(!row) missing('Cần lưu cấu hình kết nối trước khi thử.');
    requireEndpoint(service.allows,row.config);
    const tags=await readTags(db,factory,id);
    res.json(await service.test(factory,id,row.config,tags,req.query.protocol==='tcp'));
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
