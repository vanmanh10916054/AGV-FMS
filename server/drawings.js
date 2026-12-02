import {HttpError, requireInput} from './validate.js';

const limit = 12 * 1024 * 1024;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const columns = 'd.id,d.version,d.kind,d.name,d.original_name AS "originalName",d.meta,d.status,d.uploader,d.created_at AS "uploadedAt",d.layout_revision AS "layoutRevision"';

export async function migrateDrawings(db) {
  await db.query(
    "CREATE TABLE IF NOT EXISTS drawing_files (" +
    "id uuid PRIMARY KEY DEFAULT gen_random_uuid(), factory text NOT NULL REFERENCES factories(code) ON DELETE CASCADE," +
    "body bytea NOT NULL CHECK (octet_length(body) BETWEEN 1 AND 12582912));" +
    "CREATE TABLE IF NOT EXISTS drawings (" +
    "id uuid PRIMARY KEY DEFAULT gen_random_uuid(), factory text NOT NULL REFERENCES factories(code) ON DELETE CASCADE," +
    "version integer NOT NULL, kind text NOT NULL CHECK (kind IN ('pdf','dxf')), name text NOT NULL," +
    "original_name text NOT NULL, file_id uuid NOT NULL REFERENCES drawing_files(id), meta jsonb NOT NULL," +
    "status text NOT NULL CHECK (status IN ('draft','published','archived')), uploader text NOT NULL," +
    "created_at timestamptz NOT NULL DEFAULT now(), layout_revision integer NOT NULL," +
    "UNIQUE (factory,version));" +
    "CREATE UNIQUE INDEX IF NOT EXISTS drawings_published ON drawings(factory) WHERE status='published';"
  );
}

const numeric = (value,min,max) => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
const clean = value => typeof value === 'string' && value.trim() && value.length <= 180 && !/[\u0000-\u001f]/.test(value);
export function drawingMetadata(input) {
  requireInput(input && ['mm','m'].includes(input.unit) && numeric(input.scale,1e-9,1e9) &&
    numeric(input.x,-1e9,1e9) && numeric(input.y,-1e9,1e9) && [0,90,180,270].includes(input.rotation) &&
    numeric(input.opacity,0,1) && numeric(input.brightness,.2,3) && /^#[0-9a-f]{6}$/i.test(input.background) &&
    Number.isInteger(input.page) && numeric(input.page,1,500) &&
    typeof input.locked === 'boolean', 'Kiểm tra tỷ lệ, gốc, trang, màu và góc xoay bản vẽ.');
  const layers = input.layers ?? [];
  requireInput(Array.isArray(layers) && layers.length <= 1000 && layers.every(layer => clean(layer?.name) &&
    typeof layer.visible === 'boolean' && typeof layer.locked === 'boolean') &&
    new Set(layers.map(layer=>layer.name)).size===layers.length &&
    (input.agvLayer == null || clean(input.agvLayer)), 'Cấu hình layer bản vẽ không hợp lệ.');
  const {unit,scale,x,y,rotation,opacity,brightness,background,page,locked,agvLayer=null} = input;
  return {unit,scale,x,y,rotation,opacity,brightness,background,page,locked,agvLayer,
    layers:layers.map(({name,visible,locked})=>({name,visible,locked}))};
}

export function drawingKind(file) {
  requireInput(Buffer.isBuffer(file) && file.length && file.length <= limit, 'Tệp bản vẽ phải có dung lượng tối đa 12 MiB.');
  const prefix = file.subarray(0,1024).toString('utf8');
  if (/%PDF-[12]\.\d/.test(prefix) && /%%EOF/.test(file.subarray(-2048).toString('ascii'))) return 'pdf';
  if (/^\s*0\s*[\r\n]+\s*SECTION\b/i.test(prefix)) return 'dxf';
  throw new HttpError(415,'Cần PDF hợp lệ hoặc DXF dạng văn bản.');
}

export async function publishedDrawing(db,factory) {
  const {rows:[drawing]} = await db.query('SELECT '+columns+" FROM drawings d WHERE d.factory=$1 AND d.status='published'",[factory]);
  return drawing ?? null;
}

async function find(db,factory,id) {
  requireInput(uuid.test(id),'Mã bản vẽ không hợp lệ.');
  const {rows:[row]} = await db.query('SELECT '+columns+', d.file_id AS "fileId" FROM drawings d WHERE d.factory=$1 AND d.id=$2',[factory,id]);
  if (!row) throw new HttpError(404,'Không tìm thấy bản vẽ của nhà máy.');
  return row;
}

export function registerDrawings(api,scope,db) {
  const prefix='/f/:f/drawings';
  api.get(prefix,scope('viewer',async(req,res,factory)=>{
    const {rows}=await db.query('SELECT '+columns+" FROM drawings d WHERE d.factory=$1 AND d.status='published'",[factory]);
    res.json(rows);
  }));
  api.get(prefix+'/versions',scope('engineer',async(req,res,factory)=>{
    const {rows}=await db.query('SELECT '+columns+' FROM drawings d WHERE d.factory=$1 ORDER BY d.version DESC',[factory]);
    res.json(rows);
  }));
  api.get(prefix+'/:id/file',scope('viewer',async(req,res,factory)=>{
    await sendFile(req,res,factory,false);
  }));
  api.get(prefix+'/:id/original',scope('engineer',async(req,res,factory)=>{
    await sendFile(req,res,factory,true);
  }));
  async function sendFile(req,res,factory,draft) {
    const row=await find(db,factory,req.params.id);
    if (!draft && row.status!=='published') throw new HttpError(404,'Bản vẽ chưa được công bố.');
    const {rows:[file]}=await db.query('SELECT body FROM drawing_files WHERE id=$1 AND factory=$2',[row.fileId,factory]);
    if(!file) throw new HttpError(404,'Không tìm thấy tệp bản vẽ.');
    res.set({'Cache-Control':'private, no-store','Content-Disposition':'attachment','Content-Type':'application/octet-stream'});
    res.send(file.body);
  }
}
