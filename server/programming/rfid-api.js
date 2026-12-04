import {factoryLock,getLayout,transaction} from '../store.js';
import {stageRfid,updatePublishedRfid} from '../cad-store.js';
import {HttpError,requireInput} from '../validate.js';
import {allRfids,getRfid,parseRfid,validRfidId,writeRfid} from './rfid-store.js';
import {syncRouteRfidUids} from './routes-store.js';

async function routeUsage(db,factory,id) {
  const {rows}=await db.query(`SELECT r.route_id::text AS id,r.name,r.group_id AS "group",r.route_number AS number,
    EXISTS(SELECT 1 FROM route_steps s WHERE (s.factory_id,s.route_id,s.rfid_id)=(r.factory_id,r.route_id,$2)) AS current,
    EXISTS(SELECT 1 FROM route_versions v WHERE (v.factory_id,v.route_id)=(r.factory_id,r.route_id) AND v.state='published'
      AND v.snapshot->'steps' @> $3::jsonb) AS active
    FROM routes r WHERE r.factory_id=$1 ORDER BY r.group_id,r.route_number`,[factory,id,JSON.stringify([{rfidId:id}])]);
  return rows.filter(row=>row.current||row.active);
}
export function registerRfidApi(api,scope,db,plc) {
  api.get('/f/:f/rfids',scope('viewer',async(req,res,factory)=>res.json(await allRfids(db,factory))));
  api.get('/f/:f/rfids/:id/routes',scope('viewer',async(req,res,factory)=>{
    const card=await getRfid(db,factory,req.params.id);
    res.json(await routeUsage(db,factory,card.id));
  }));
  api.get('/f/:f/rfids-next-number',scope('viewer',async(req,res,factory)=>{
    const {rows:[row]}=await db.query('SELECT COALESCE(max(card_number),0)+1 AS number FROM rfid_nodes WHERE factory_id=$1',[factory]);
    res.json(row.number);
  }));
  api.post('/f/:f/rfids',scope('engineer',async(req,res,factory)=>{
    const payload=parseRfid(req.body);
    requireInput(!payload.nodeId,'Đưa RFID vào bản nháp CAD để tạo liên kết.');
    const created=await transaction(db,async client=>{
      await factoryLock(client,factory);
      return writeRfid(client,factory,payload);
    });
    res.status(200).json(created);
  }));
  api.put('/f/:f/rfids/:id',scope('engineer',async(req,res,factory)=>{
    const payload=parseRfid(req.body);
    const result=await transaction(db,async client=>{
      await factoryLock(client,factory);
      const current=await getRfid(client,factory,req.params.id);
      if(req.body.updatedAt!==undefined&&req.body.updatedAt!==new Date(current.updatedAt).toISOString()) throw new HttpError(409,'RFID đã thay đổi.');
      const saved=await writeRfid(client,factory,{...payload,nodeId:current.nodeId},current.id);
      if(current.nodeId) await updatePublishedRfid(client,factory,current,saved,req.user.username);
      await syncRouteRfidUids(client,factory,[saved],req.user.username);
      return getRfid(client,factory,current.id);
    });
    plc.routesChanged?.(factory);
    res.json(result);
  }));
  api.delete('/f/:f/rfids/:id',scope('engineer',async(req,res,factory)=>{
    await transaction(db,async client=>{
      await factoryLock(client,factory);
      const current=await getRfid(client,factory,req.params.id);
      const used=await routeUsage(client,factory,current.id);
      if(used.length&&req.body?.confirmUsage!==true) {
        throw new HttpError(409,'Cần xác nhận xóa RFID đang được dùng trong '+used.map(route=>route.name).join(', ')+'.');
      }
      await client.query('UPDATE rfid_nodes SET deleted_at=now(),active=false,node_id=NULL,updated_at=now() WHERE factory_id=$1 AND id=$2',
        [factory,current.id]);
      if(current.nodeId) await updatePublishedRfid(client,factory,current,null,req.user.username);
    });
    plc.routesChanged?.(factory);
    res.sendStatus(204);
  }));
  api.post('/f/:f/rfids/import',scope('engineer',async(req,res,factory)=>{
    const items=req.body?.items;
    requireInput(Array.isArray(items)&&items.length>=1&&items.length<=5000,'Chọn tối đa 5.000 thẻ RFID.');
    const records=items.map(item=>({data:parseRfid(item),id:item.id||null}));
    const result=await transaction(db,async client=>{
      await factoryLock(client,factory);
      const output=[],changed=[];
      for(const {id,data} of records) {
        const row=id?await getRfid(client,factory,id):null;
        if(row?.nodeId) throw new HttpError(409,'Chỉnh sửa RFID '+row.name+' trên bản đồ để đồng bộ điểm CAD đã liên kết.');
        const saved=await writeRfid(client,factory,{...data,nodeId:null},id);
        if(row&&row.uid!==saved.uid) changed.push(saved);
        output.push(saved);
      }
      if(changed.length) await syncRouteRfidUids(client,factory,changed,req.user.username);
      return output;
    });
    plc.routesChanged?.(factory);
    res.json(result);
  }));
  api.post('/f/:f/rfids/:id/cad-draft',scope('engineer',async(req,res,factory)=>{
    requireInput(validRfidId(req.params.id),'Mã RFID không hợp lệ.');
    const result=await transaction(db,async client=>{
      await factoryLock(client,factory);
      const card=await getRfid(client,factory,req.params.id);
      const published=await getLayout(client,factory);
      return stageRfid(client,factory,published,card,req.user.username);
    });
    res.json(result);
  }));
}
