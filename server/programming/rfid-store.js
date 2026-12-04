import {randomUUID} from 'node:crypto';
import {HttpError,identifier,integer,requireInput} from '../validate.js';
import {parseUID,validUID} from '../../web/programming/model.js';

const CARD_MAX=2147483647;
const guid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
export const validRfidId=value=>typeof value==='string'&&guid.test(value);
const coordinate=value=>Number.isFinite(value)&&Math.abs(value)<=1e9;
const label=(value,max)=>typeof value==='string'&&value.length<=max;
export function parseRfid(input) {
  requireInput(input&&typeof input==='object','Dữ liệu RFID không hợp lệ.');
  const cardNumber=Number(input.cardNumber),uid=parseUID(input.uid);
  const {name,x,y,heading=0,layer='RFID',notes='',active=true}=input;
  const nodeId=input.nodeId||null;
  requireInput(integer(cardNumber,1,CARD_MAX)&&validUID(uid)&&label(name,100)&&name.trim()&&
    coordinate(x)&&coordinate(y)&&Number.isFinite(heading)&&Math.abs(heading)<=360&&
    identifier(layer)&&label(notes,500)&&typeof active==='boolean'&&
    (nodeId===null||label(nodeId,100)),'Kiểm tra số thẻ, UID UINT32, tọa độ và thuộc tính RFID.');
  return {cardNumber,uid,name:name.trim(),x,y,heading,layer,notes,active,nodeId};
}

const fields=`id::text,factory_id AS factory,card_number AS "cardNumber",name,uid,x,y,heading,layer,'rfid' AS type,notes,active,
  node_id AS "nodeId",updated_at AS "updatedAt"`;
const dto=row=>row?{...row,layoutId:row.factory,uid:Number(row.uid)}:row;
export async function allRfids(db,factory) {
  const {rows}=await db.query('SELECT '+fields+' FROM rfid_nodes WHERE factory_id=$1 AND deleted_at IS NULL ORDER BY card_number',[factory]);
  return rows.map(dto);
}
export async function getRfid(db,factory,id) {
  requireInput(validRfidId(id),'Mã RFID không hợp lệ.');
  const {rows:[row]}=await db.query('SELECT '+fields+' FROM rfid_nodes WHERE factory_id=$1 AND id=$2 AND deleted_at IS NULL',[factory,id]);
  if(!row) throw new HttpError(404,'Không tìm thấy RFID tại nhà máy.');
  return dto(row);
}
export async function writeRfid(db,factory,input,id) {
  const fieldsIn=[factory,id??randomUUID(),input.cardNumber,input.name,input.uid,input.x,input.y,input.heading,
    input.layer,'rfid',input.notes,input.active,input.nodeId];
  let data;
  if(id) {
    data=await db.query(`UPDATE rfid_nodes SET card_number=$3,name=$4,uid=$5,x=$6,y=$7,heading=$8,layer=$9,
      type=$10,notes=$11,active=$12,node_id=$13,updated_at=now() WHERE factory_id=$1 AND id=$2 RETURNING `+fields,fieldsIn);
  } else data=await db.query(`INSERT INTO rfid_nodes(factory_id,id,card_number,name,uid,x,y,heading,layer,type,notes,active,node_id)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING `+fields,fieldsIn);
  return dto(data.rows[0]);
}

export async function syncPublishedRfids(client,factory,layout) {
  const records=await allRfids(client,factory);
  const {rows:retired}=await client.query('SELECT card_number AS "cardNumber" FROM rfid_nodes WHERE factory_id=$1 AND deleted_at IS NOT NULL',[factory]);
  const occupied=new Set([...records,...retired].map(item=>item.cardNumber));
  const byUid=new Map(records.map(item=>[item.uid,item]));
  const published=layout.nodes.filter(node=>validUID(node.rfid));
  const assigned=new Map(published.map(node=>[node.id,node.rfid]));
  for(const row of records) if(row.nodeId&&assigned.get(row.nodeId)!==row.uid) {
    await client.query('UPDATE rfid_nodes SET node_id=NULL,updated_at=now() WHERE factory_id=$1 AND id=$2',[factory,row.id]);
    row.nodeId=null;
  }
  let next=1;
  for(const node of published) {
    const uid=node.rfid;
    const current=byUid.get(uid);
    if(current?.nodeId&&current.nodeId!==node.id) {
      throw new HttpError(409,'UID '+uid+' đã thuộc một thẻ RFID khác tại nhà máy.');
    }
    if(!current) {
      while(occupied.has(next)) next++;
      occupied.add(next);
    }
    const input={cardNumber:current?.cardNumber??next,name:node.label?.trim()||current?.name||node.id,
      uid,x:node.x,y:node.y,heading:node.heading??0,layer:node.layer??'RFID',
      notes:node.notes??current?.notes??'',active:current?.active??true,nodeId:node.id};
    await writeRfid(client,factory,input,current?.id);
  }
}

export async function createRfidTables(client) {
  await client.query(`CREATE TABLE IF NOT EXISTS rfid_nodes(
    factory_id text NOT NULL REFERENCES factories(code),id uuid NOT NULL,card_number integer NOT NULL CHECK(card_number>0),
    name text NOT NULL,uid bigint NOT NULL CHECK(uid BETWEEN 0 AND 4294967295),
    x double precision NOT NULL,y double precision NOT NULL,heading double precision NOT NULL,layer text NOT NULL,
    type text NOT NULL,notes text NOT NULL,active boolean NOT NULL,node_id text,updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(factory_id,id),UNIQUE(factory_id,uid),UNIQUE(factory_id,card_number),UNIQUE(factory_id,node_id)
  ); ALTER TABLE rfid_nodes ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
  UPDATE rfid_nodes SET type='rfid' WHERE type<>'rfid'`);
}
