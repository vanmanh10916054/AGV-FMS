import {factoryLock,getLayout,transaction} from '../store.js';
import {stageRfid} from '../cad-store.js';
import {HttpError,requireInput} from '../validate.js';
import {allRfids,getRfid,parseRfid,validRfidId,writeRfid} from './rfid-store.js';

export function registerRfidApi(api,scope,db) {
  api.get('/f/:f/rfids',scope('viewer',async(req,res,factory)=>res.json(await allRfids(db,factory))));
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
      if(current.nodeId&&current.uid!==payload.uid) throw new HttpError(409,'Đổi UID của điểm đã công bố trong Layout Editor trước.');
      return writeRfid(client,factory,{...payload,nodeId:current.nodeId},current.id);
    });
    res.json(result);
  }));
  api.delete('/f/:f/rfids/:id',scope('engineer',async(req,res,factory)=>{
    await transaction(db,async client=>{
      await factoryLock(client,factory);
      const current=await getRfid(client,factory,req.params.id);
      if(current.nodeId) throw new HttpError(409,'Gỡ UID khỏi layout công bố trước khi xóa thẻ.');
      const used=await client.query(`SELECT 1 FROM route_steps WHERE factory_id=$1 AND rfid_id=$2
        UNION ALL SELECT 1 FROM route_versions v WHERE v.factory_id=$1 AND v.state='published'
        AND v.snapshot->'steps' @> $3::jsonb LIMIT 1`,
      [factory,current.id,JSON.stringify([{rfidId:current.id}])]);
      if(used.rowCount) throw new HttpError(409,'RFID đang được sử dụng trong tuyến nháp hoặc công bố.');
      try {await client.query('DELETE FROM rfid_nodes WHERE factory_id=$1 AND id=$2',[factory,current.id]);}
      catch(error) {
        if(error.code==='23503') throw new HttpError(409,'Thẻ đang được tham chiếu trong một bản nháp tuyến.');
        throw error;
      }
    });
    res.sendStatus(204);
  }));
  api.post('/f/:f/rfids/import',scope('engineer',async(req,res,factory)=>{
    const items=req.body?.items;
    requireInput(Array.isArray(items)&&items.length>=1&&items.length<=5000,'Chọn tối đa 5.000 thẻ RFID.');
    const records=items.map(item=>({data:parseRfid(item),id:item.id||null}));
    const result=await transaction(db,async client=>{
      await factoryLock(client,factory);
      const output=[];
      for(const {id,data} of records) {
        const row=id?await getRfid(client,factory,id):null;
        if(row?.nodeId&&row.uid!==data.uid) throw new HttpError(409,'Đổi UID của điểm đã công bố trong Layout Editor trước.');
        output.push(await writeRfid(client,factory,{...data,nodeId:row?.nodeId??null},id));
      }
      return output;
    });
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
