import {can,factoryLock,getLayout,transaction} from './store.js';
import {HttpError,integer,requireInput,validLayout} from './validate.js';
import {makeDrawing,arcThrough,at,unitRatio} from '../web/cad/model.js';
import {syncPublishedRfids} from './programming/rfid-store.js';

const conflict=detail=>{throw new HttpError(409,detail);};
const versionTag=revision=>'"d'+revision+'"';
const MAX_REV=2147483647;
const layoutInput=(body,requireCad=false)=>{
  requireInput((!requireCad||body?.cad)&&validLayout(body),'Kiểm tra đối tượng CAD, layer, ảnh nền và Navigation Graph.');
  requireInput(Buffer.byteLength(JSON.stringify(body))<=12000000,'Bản vẽ vượt giới hạn 12 MB sau khi xử lý.');
};

export async function migrateCad(db) {
  await transaction(db,async client=>{
    await client.query(`
      CREATE TABLE IF NOT EXISTS cad_drafts(
        factory text PRIMARY KEY REFERENCES factories(code), revision integer NOT NULL,
        base_revision integer NOT NULL, body jsonb, author text, updated timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS layout_versions(
        factory text REFERENCES factories(code), revision integer NOT NULL,
        state text NOT NULL CHECK(state IN ('published','archived')),
        body jsonb NOT NULL, author text, published timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY(factory,revision)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS layout_versions_current ON layout_versions(factory) WHERE state='published';
      WITH installed AS (
        INSERT INTO schema_migrations(version) VALUES(3)
        ON CONFLICT DO NOTHING RETURNING version
      )
      INSERT INTO layout_versions(factory,revision,state,body)
      SELECT l.factory,l.revision,'published',l.body FROM layouts l
        JOIN factories f ON f.code=l.factory CROSS JOIN installed
      ON CONFLICT DO NOTHING;
    `);
  });
}

export async function seedCadVersion(client,factory,body,author) {
  await client.query("INSERT INTO layout_versions(factory,revision,state,body,author) VALUES($1,0,'published',$2,$3)",
    [factory,body,author]);
}

async function validatePublishedChange(client,factory,body) {
  const {rows:active}=await client.query(`SELECT target,kind,status FROM tasks WHERE factory=$1
    AND status IN ('queued','simulated_assigned')`,[factory]);
  if(active.some(task=>task.status==='simulated_assigned')) conflict('Chờ xe đang chạy hoàn thành trước khi công bố layout.');
  const points=new Map(body.nodes.map(node=>[node.id,node]));
  if(active.some(task=>!points.has(task.target)||(task.kind==='charge'&&points.get(task.target).type!=='charger'))) {
    conflict('Layout cần giữ đích của các nhiệm vụ đang chờ.');
  }
  const {rows:charging}=await client.query('SELECT sim_node FROM vehicles WHERE factory=$1 AND charge_until IS NOT NULL',[factory]);
  if(charging.some(vehicle=>points.get(vehicle.sim_node)?.type!=='charger')) conflict('Một trạm đang có xe sạc.');
}

async function recordPublication(client,factory,body,author) {
  await validatePublishedChange(client,factory,body);
  const previous=await getLayout(client,factory);
  const units=unitRatio(previous.body.cad?.unit??'mm',body.cad?.unit??'mm');
  if(units!==1) {
    const overflow=await client.query('SELECT 1 FROM rfid_nodes WHERE factory_id=$1 AND greatest(abs(x),abs(y))*$2>1e9 LIMIT 1',[factory,units]);
    if(overflow.rowCount) conflict('Đổi đơn vị làm tọa độ RFID vượt phạm vi.');
    await client.query('UPDATE rfid_nodes SET x=x*$2,y=y*$2,updated_at=now() WHERE factory_id=$1',[factory,units]);
  }
  await syncPublishedRfids(client,factory,body);
  const {rows:[published]}=await client.query('UPDATE layouts SET body=$2,revision=revision+1 WHERE factory=$1 RETURNING revision',[factory,body]);
  await client.query("UPDATE layout_versions SET state='archived' WHERE factory=$1 AND state='published'",[factory]);
  await client.query("INSERT INTO layout_versions(factory,revision,state,body,author) VALUES($1,$2,'published',$3,$4)",
    [factory,published.revision,body,author]);
  return published.revision;
}

export async function updatePublishedRfid(client,factory,current,card,author) {
  const keys=['x','y','layer','uid','name','heading','notes'];
  if(card&&keys.every(key=>current[key]===card[key])) return;
  const {body}=await getLayout(client,factory);
  const original=body.nodes.find(node=>node.id===current.nodeId&&node.rfid===current.uid);
  if(!original) conflict('Liên kết RFID với Layout đã thay đổi. Tải lại trước khi lưu.');
  const target={...original};
  if(card) Object.assign(target,{x:card.x,y:card.y,rfid:card.uid,label:card.name,layer:card.layer,heading:card.heading,notes:card.notes});
  else delete target.rfid;
  const nodes=body.nodes.map(node=>node.id===target.id?target:node);
  const edges=original.x===target.x&&original.y===target.y?body.edges:moveNodeArcs(body.edges,nodes,target.id);
  const next={...body,nodes,edges};
  layoutInput(next);
  await recordPublication(client,factory,next,author);
}
function moveNodeArcs(edges,nodes,id) {
  const byId=new Map(nodes.map(node=>[node.id,node]));
  return edges.map(edge=>{
    if(!edge.arc||edge.from!==id&&edge.to!==id) return edge;
    const midpoint=at(edge.arc.c,edge.arc.r,edge.arc.start+edge.arc.sweep/2);
    const arc=arcThrough(byId.get(edge.from),midpoint,byId.get(edge.to));
    return arc?{...edge,arc}:{...edge,arc:undefined,control:midpoint};
  });
}

export async function stageRfid(client,factory,published,card,author) {
  const draft=await readDraft(client,factory);
  if(draft?.body&&draft.base_revision!==published.revision) conflict('Bản nháp CAD dựa trên phiên bản cũ. Cập nhật nháp trước khi thêm RFID.');
  const layout=makeDrawing(draft?.body??published.body);
  if(!layout.cad.layers.some(layer=>layer.id===card.layer&&!layer.locked)) conflict('Chọn layer có sẵn và mở khóa trong Layout Editor.');
  const possible=layout.nodes.find(node=>node.rfid===card.uid);
  const id=card.nodeId??possible?.id??'RF-'+card.id;
  if(possible&&possible.id!==id) conflict('UID đã gắn tại một điểm khác trong bản nháp CAD.');
  const original=layout.nodes.find(node=>node.id===id);
  if(original?.rfid!==undefined&&original.rfid!==card.uid) conflict('Điểm đã gắn UID khác trong bản nháp CAD.');
  const updated={...original,id,x:card.x,y:card.y,rfid:card.uid,type:original?.type??'rfid',
    label:card.name,layer:card.layer,heading:card.heading,notes:card.notes};
  if(original) layout.nodes=layout.nodes.map(node=>node.id===id?updated:node);
  else layout.nodes=[...layout.nodes,updated];
  if(original&&(original.x!==updated.x||original.y!==updated.y)) layout.edges=moveNodeArcs(layout.edges,layout.nodes,id);
  layoutInput(layout,true);
  const saved=await replaceDraft(client,factory,layout,published.revision,author);
  return {nodeId:id,draftRevision:saved.revision,publishedRevision:published.revision};
}

export async function updateLegacyLayout(db,factory,body,header,author) {
  layoutInput(body);
  if(header!==undefined) requireInput(/^"\d+"$/.test(header),'Phiên bản layout không hợp lệ.');
  return transaction(db,async client=>{
    await factoryLock(client,factory);
    const current=await getLayout(client,factory);
    if(header&&header!=='"'+current.revision+'"') conflict('Layout đã thay đổi. Tải lại trước khi lưu.');
    if(current.body.cad||body.cad||body.zones) conflict('Dùng bản nháp CAD và công bố để cập nhật layout V0.3.');
    return recordPublication(client,factory,body,author);
  });
}

const readDraft=async(client,factory)=>(await client.query(
  'SELECT revision,base_revision,body,author,updated FROM cad_drafts WHERE factory=$1',[factory])).rows[0];

function checkDraft(req,current,draft,baseRevision) {
  const header=req.get('If-Match');
  requireInput(/^"d\d+"$/.test(header??'')&&integer(baseRevision,0,MAX_REV),'Cần phiên bản bản nháp và bản công bố gốc.');
  if(header!==versionTag(draft?.revision??0)||baseRevision!==current.revision) {
    conflict('Một kỹ sư khác đã thay đổi layout. Tải lại hoặc xuất JSON để giữ phần đang sửa.');
  }
}
function draftResult(current,draft) {
  return {
    layout:draft?.body??current.body,state:draft?.body?'draft':'published',
    publishedRevision:current.revision,draftRevision:draft?.revision??0,
    baseRevision:draft?.body?draft.base_revision:current.revision,
    author:draft?.body?draft.author:null,updated:draft?.body?draft.updated:null
  };
}

async function replaceDraft(client,factory,body,base,author) {
  const {rows:[draft]}=await client.query(`
    INSERT INTO cad_drafts(factory,revision,base_revision,body,author) VALUES($1,1,$2,$3,$4)
    ON CONFLICT(factory) DO UPDATE SET revision=cad_drafts.revision+1,base_revision=EXCLUDED.base_revision,
      body=EXCLUDED.body,author=EXCLUDED.author,updated=now()
    RETURNING revision,base_revision,body,author,updated
  `,[factory,base,body,author]);
  return draft;
}
function reply(res,result) {
  res.set('ETag',versionTag(result.draftRevision)).json(result);
}

export function registerCadApi(api,scope,db) {
  api.get('/f/:f/cad',scope('viewer',async(req,res,factory)=>{
    const design=can(req.user,factory,'engineer');
    const {rows:[row]}=await db.query(`
      SELECT l.revision AS published_revision,
        CASE WHEN d.body IS NOT NULL THEN d.body ELSE l.body END AS body,
        d.revision AS draft_revision, d.body IS NOT NULL AS has_draft, d.base_revision,d.author,d.updated
      FROM layouts l LEFT JOIN cad_drafts d ON d.factory=l.factory AND $2 WHERE l.factory=$1
    `,[factory,design]);
    const current={body:row.body,revision:row.published_revision};
    const draft=row.draft_revision===null?null:{revision:row.draft_revision,body:row.has_draft?row.body:null,
      base_revision:row.base_revision,author:row.author,updated:row.updated};
    reply(res,draftResult(current,draft));
  }));

  api.get('/f/:f/cad/versions',scope('engineer',async(req,res,factory)=>{
    const before=req.query.before===undefined?null:Number(req.query.before);
    requireInput(before===null||typeof req.query.before==='string'&&/^\d+$/.test(req.query.before)&&integer(before,0,MAX_REV),
      'Phiên bản phân trang không hợp lệ.');
    const {rows}=await db.query(`SELECT revision,state,author,published FROM layout_versions
      WHERE factory=$1 AND ($2::integer IS NULL OR revision<$2) ORDER BY revision DESC LIMIT 100`,[factory,before]);
    res.json(rows);
  }));

  api.put('/f/:f/cad/draft',scope('engineer',async(req,res,factory)=>{
    const {layout,baseRevision}=req.body??{};
    layoutInput(layout,true);
    const result=await transaction(db,async client=>{
      await factoryLock(client,factory);
      const current=await getLayout(client,factory);
      checkDraft(req,current,await readDraft(client,factory),baseRevision);
      const draft=await replaceDraft(client,factory,layout,current.revision,req.user.username);
      return draftResult(current,draft);
    });
    const {layout:ignored,...metadata}=result;
    reply(res,metadata);
  }));

  api.post('/f/:f/cad/publish',scope('engineer',async(req,res,factory)=>{
    const result=await transaction(db,async client=>{
      await factoryLock(client,factory);
      const current=await getLayout(client,factory),draft=await readDraft(client,factory);
      checkDraft(req,current,draft,req.body?.baseRevision);
      if(!draft?.body) conflict('Chưa có bản nháp để công bố.');
      if(draft.base_revision!==current.revision) conflict('Bản nháp đang dựa trên phiên bản cũ.');
      layoutInput(draft.body,true);
      const revision=await recordPublication(client,factory,draft.body,req.user.username);
      const cleared=await replaceDraft(client,factory,null,revision,req.user.username);
      return draftResult({body:draft.body,revision},cleared);
    });
    const {layout:ignored,...metadata}=result;
    reply(res,metadata);
  }));

  api.post('/f/:f/cad/versions/:revision/restore',scope('engineer',async(req,res,factory)=>{
    const revision=Number(req.params.revision);
    requireInput(/^\d+$/.test(req.params.revision)&&integer(revision,0,MAX_REV),'Phiên bản cần khôi phục không hợp lệ.');
    const result=await transaction(db,async client=>{
      await factoryLock(client,factory);
      const current=await getLayout(client,factory);
      checkDraft(req,current,await readDraft(client,factory),req.body?.baseRevision);
      const {rows:[version]}=await client.query('SELECT body FROM layout_versions WHERE factory=$1 AND revision=$2',[factory,revision]);
      if(!version) throw new HttpError(404,'Không tìm thấy phiên bản của nhà máy.');
      const layout=makeDrawing(version.body);
      layoutInput(layout,true);
      const draft=await replaceDraft(client,factory,layout,current.revision,req.user.username);
      return draftResult(current,draft);
    });
    reply(res,result);
  }));
}
