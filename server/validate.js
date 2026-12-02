import {isIP} from 'node:net';
import {segmentLength} from '../web/geometry.js';
import {edgeId,navTypes} from '../web/cad/navigation.js';
import {defaultLayers,hexColor} from '../web/cad/model.js';
import {validUID} from '../web/programming/model.js';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function requireInput(condition, message = 'Dữ liệu không hợp lệ.') {
  if (!condition) throw new HttpError(400, message);
}

export const factoryCode = value => typeof value === 'string' && /^[A-Z0-9][A-Z0-9_-]{0,15}$/.test(value);
export const identifier = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(value);
export const integer = (value, low, high) => Number.isInteger(value) && value >= low && value <= high;
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const coordinate = value => Number.isFinite(value) && Math.abs(value) <= 1e9;
const point = value => object(value) && coordinate(value.x) && coordinate(value.y);
const label = value => typeof value === 'string' && value.length <= 100;
const boundedText = (value,max) => typeof value === 'string' && value.length <= max;
const finiteRange = (value,min,max) => Number.isFinite(value) && value>=min && value<=max;
const optional = (value,predicate) => value === undefined || predicate(value);
const flag = value => typeof value === 'boolean';
const isRaster = value => typeof value === 'string' && value.length <= 3600000 &&
  /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(value);

function validCad(cad,layout,used) {
  if(!object(cad)||!['mm','m'].includes(cad.unit)||!Array.isArray(cad.layers)||cad.layers.length>256||
    !Array.isArray(cad.entities)||cad.entities.length>20000||!Array.isArray(cad.rasters)||cad.rasters.length>10||
    !optional(cad.legacyVisible,flag)) return false;
  const layers=new Set(),names=new Set();
  for(const layer of cad.layers) {
    if(!object(layer)||!identifier(layer.id)||layers.has(layer.id)||!boundedText(layer.name,64)||!layer.name.trim()||
      names.has(layer.name.trim().toLowerCase())||!hexColor(layer.color)||!flag(layer.visible)||!flag(layer.locked)||
      !optional(layer.width,value=>finiteRange(value,.5,8))) return false;
    layers.add(layer.id);names.add(layer.name.trim().toLowerCase());
  }
  if(Object.keys(defaultLayers).some(id=>!layers.has(id))||
    [...layout.nodes,...(layout.zones??[])].some(item=>item.layer!==undefined&&!layers.has(item.layer))) return false;
  let total=0;
  for(const entity of cad.entities) {
    if(!object(entity)||!identifier(entity.id)||used.has(entity.id)||!layers.has(entity.layer)) return false;
    used.add(entity.id);
    const {type,points}=entity;
    if(type==='arc'||type==='circle') {
      if(!point(entity.c)||!finiteRange(entity.r,1e-8,1e9)) return false;
      if(type==='arc'&&(!finiteRange(entity.start,-2*Math.PI,2*Math.PI)||!Number.isFinite(entity.sweep)||
        Math.abs(entity.sweep)<=1e-8||Math.abs(entity.sweep)>=2*Math.PI)) return false;
    } else if(type==='text') {
      if(!point(entity.p)||!finiteRange(entity.height,1e-8,1e9)||!boundedText(entity.text,4000)||
        !optional(entity.rotation,value=>finiteRange(value,-2*Math.PI,2*Math.PI))) return false;
    } else if(['line','polyline','rectangle','dimension'].includes(type)) {
      if(!Array.isArray(points)||points.length<2||points.length>5000||!points.every(point)||
        !optional(entity.closed,flag)||!optional(entity.bulges,list=>Array.isArray(list)&&list.length===points.length&&
          list.every(value=>finiteRange(value,-1e5,1e5)))) return false;
      if(type==='line'&&points.length!==2||type==='dimension'&&points.length!==3||type==='rectangle'&&points.length!==4||
        entity.closed&&points.length<3) return false;
      total+=points.length;
      if(total>150000) return false;
    } else return false;
  }
  let bytes=0;
  for(const image of cad.rasters) {
    if(!point(image)||!identifier(image.id)||used.has(image.id)||!boundedText(image.name,100)||
      !finiteRange(image.width,1e-8,1e9)||!finiteRange(image.height,1e-8,1e9)||
      !flag(image.visible)||!flag(image.locked)||!isRaster(image.data)) return false;
    used.add(image.id);
    bytes+=image.data.length;
    if(bytes>6500000) return false;
  }
  return true;
}

export function validLayout(layout) {
  if (!object(layout) || !Array.isArray(layout.nodes) || !Array.isArray(layout.edges)) return false;
  if (layout.nodes.length > 5000 || layout.edges.length > 10000) return false;
  const ids = new Map();
  const rfids = new Set();
  const calls = new Set();
  for (const node of layout.nodes) {
    if (!point(node) || typeof node.id !== 'string' || !node.id.length || node.id.length > 100 || ids.has(node.id)) return false;
    if (!optional(node.type,type=>Object.hasOwn(navTypes,type)) || !optional(node.label,label) ||
      !optional(node.notes,value=>boundedText(value,500)) || !optional(node.heading,value=>finiteRange(value,-360,360)) ||
      !optional(node.layer,identifier)) return false;
    if (node.rfid !== undefined) {
      if (!validUID(node.rfid) || rfids.has(node.rfid)) return false;
      rfids.add(node.rfid);
    }
    if (node.type==='call') {
      if (!identifier(node.buttonCode) || calls.has(node.buttonCode) || !optional(node.priority,value=>integer(value,0,100)) ||
        !optional(node.plcAddress,value=>boundedText(value,64))) return false;
      calls.add(node.buttonCode);
    }
    ids.set(node.id,node);
  }
  if (layout.nodes.some(node=>node.callPoint!==undefined && (node.type!=='call'||node.callPoint===node.id||!ids.has(node.callPoint)))) return false;
  const routes=new Set();
  const plcRoutes=new Set();
  let vertices=0;
  for (const [index,edge] of layout.edges.entries()) {
    if (!object(edge) || edge.from===edge.to || !ids.has(edge.from) || !ids.has(edge.to) ||
      !optional(edge.id,identifier) || !optional(edge.control,point) || !optional(edge.oneWay,flag) || !optional(edge.enabled,flag) ||
      !optional(edge.plcCode,value=>integer(value,0,4294967295)) ||
      !optional(edge.cost,value=>finiteRange(value,0,1e9)) || !optional(edge.maxSpeed,value=>finiteRange(value,.001,1e6)) ||
      !optional(edge.via,list=>Array.isArray(list)&&list.length<=2000&&list.every(point)) ||
      [edge.control,edge.via,edge.arc].filter(value=>value!==undefined).length>1) return false;
    const id=edgeId(edge,index), a=ids.get(edge.from),b=ids.get(edge.to);
    if(routes.has(id)) return false;
    routes.add(id);
    if(edge.plcCode!==undefined) {
      if(plcRoutes.has(edge.plcCode)) return false;
      plcRoutes.add(edge.plcCode);
    }
    vertices+=edge.via?.length??0;
    if(vertices>60000) return false;
    if(edge.arc!==undefined) {
      const arc=edge.arc;
      if(!object(arc)||!point(arc.c)||!finiteRange(arc.r,1e-8,1e9)||!finiteRange(arc.start,-10,10)||
        !Number.isFinite(arc.sweep)||Math.abs(arc.sweep)<=1e-8||Math.abs(arc.sweep)>=2*Math.PI) return false;
      for(const [node,theta] of [[a,arc.start],[b,arc.start+arc.sweep]]) {
        if(Math.hypot(node.x-arc.c.x-arc.r*Math.cos(theta),node.y-arc.c.y-arc.r*Math.sin(theta))>Math.max(1e-7,arc.r*1e-8)) return false;
      }
    }
    if(layout.cad&&segmentLength({...edge,a,b})<=1e-8) return false;
  }
  const used=new Set([...ids.keys(),...routes]);
  if(layout.cad&&used.size!==ids.size+routes.size) return false;
  if(layout.zones!==undefined) {
    if(!Array.isArray(layout.zones)||layout.zones.length>500) return false;
    for(const zone of layout.zones) {
      if(!object(zone)||!identifier(zone.id)||used.has(zone.id)||!label(zone.name)||!zone.name.trim()||
        !optional(zone.layer,identifier)||!integer(zone.limit,1,1000)||!optional(zone.notes,value=>boundedText(value,500))||
        !Array.isArray(zone.points)||zone.points.length<3||zone.points.length>200||!zone.points.every(point)||
        !Array.isArray(zone.routes)||zone.routes.length>routes.size||new Set(zone.routes).size!==zone.routes.length||
        !zone.routes.every(id=>routes.has(id))) return false;
      used.add(zone.id);
    }
  }
  if(layout.cad!==undefined&&!validCad(layout.cad,layout,used)) return false;
  const bg = layout.background;
  if (bg === undefined || bg === null) return true;
  if (!point(bg) || !finiteRange(bg.width, 1e-8, 1e9) || !finiteRange(bg.height, 1e-8, 1e9)) return false;
  if (bg.type === 'dxf') {
    return Array.isArray(bg.paths) && bg.paths.length <= 8000 && bg.paths.every(path =>
      typeof path === 'string' && path.length <= 1500 && /^[MLZ0-9., +-]+$/.test(path));
  }
  return bg.type === 'image' && isRaster(bg.data);
}

export function plcConfig(body) {
  requireInput(object(body) && typeof body.host === 'string' && isIP(body.host) &&
    integer(body.port, 1, 65535), 'Nhập địa chỉ IP và cổng TCP hợp lệ.');
  for (const key of ['battery', 'rfid', 'status']) {
    requireInput(integer(body[key], 0, 0xffffff), 'Địa chỉ thanh ghi D phải là số nguyên từ 0 đến 16777215.');
  }
  return {host: body.host, port: body.port, battery: body.battery, rfid: body.rfid, status: body.status};
}
