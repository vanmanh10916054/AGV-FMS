import {BlockList,isIP} from 'node:net';
import {connectionDefaults,dataTypes,signals} from '../../web/plc-model.js';
import {parseDevice,buildRead} from '../slmp.js';
import {writeRanges,memoryRequest} from './memory.js';
import {HttpError,identifier,integer,requireInput} from '../validate.js';

const range=(v,l,h)=>Number.isFinite(v)&&v>=l&&v<=h;
const word32=new Set(['INT32','UINT32','FLOAT32']);
const text=(value,limit,required=false)=>typeof value==='string'&&value.length<=limit&&(!required||value.trim().length>0);

export function endpointPolicy(spec='') {
  const rules=[];
  for(const part of spec.split(',').map(value=>value.trim()).filter(Boolean)) {
    const match=/^(?:\[([^\]]+)\]|([^:]+)):(\d{1,5})$/.exec(part);
    if(!match) throw new Error('PLC_ALLOWED_ENDPOINTS có mục IP/CIDR:cổng không hợp lệ.');
    const port=Number(match[3]);
    const [host,prefix,...extra]=(match[1]??match[2]).split('/');
    const version=isIP(host), family=version===4?'ipv4':'ipv6';
    const mask=prefix===undefined?(version===4?32:128):Number(prefix);
    if(!version||extra.length||!integer(port,1,65535)||!integer(mask,version===4?8:16,version===4?32:128)||
      prefix!==undefined&&!/^\d+$/.test(prefix)||host.includes('%')) throw Error('PLC_ALLOWED_ENDPOINTS có địa chỉ, dải hoặc cổng không hợp lệ.');
    const network=new BlockList();
    network.addSubnet(host,mask,family);
    rules.push({port,version,family,network});
  }
  return (host,port)=>{
    const version=isIP(host);
    return Boolean(version&&!host.includes('%')&&rules.some(rule=>rule.port===port&&rule.version===version&&rule.network.check(host,rule.family)));
  };
}
export function requireEndpoint(allows,config) {
  if(!allows(config.host,config.port)) throw new HttpError(403,'Endpoint PLC phải là địa chỉ nội bộ hợp lệ theo chính sách mạng máy chủ.');
}
const bounds={
  port:[1,65535],network:[0,255],pc:[0,255],moduleIo:[0,65535],station:[0,255],
  monitoringTimer:[0,65535],pollInterval:[100,60000],connectTimeout:[100,10000],readTimeout:[100,10000],
  heartbeatTimeout:[500,120000],statusIdle:[-2147483648,4294967295],statusRunning:[-2147483648,4294967295],
  statusCharging:[-2147483648,4294967295],statusFault:[-2147483648,4294967295]
};
export function connectionInput(input) {
  requireInput(input&&typeof input==='object'&&!Array.isArray(input),'Cấu hình PLC không hợp lệ.');
  const config={...connectionDefaults};
  config.host=typeof input.host==='string'?input.host.trim():'';
  config.mode=input.mode??config.mode;
  requireInput(config.mode==='simulation'&&!config.host||isIP(config.host)&&!config.host.includes('%'),'Dùng địa chỉ IP số của PLC.');
  for(const [key,[min,max]] of Object.entries(bounds)) {
    const value=input[key]??config[key];
    requireInput(integer(value,min,max),'Thông số '+key+' nằm ngoài giới hạn.');
    config[key]=value;
  }
  requireInput(new Set([config.statusIdle,config.statusRunning,config.statusCharging,config.statusFault]).size===4,
    'Các mã trạng thái PLC phải khác nhau.');
  config.enabled=input.enabled??config.enabled;
  config.writeRegions=input.writeRegions??'';
  requireInput(typeof config.writeRegions==='string'&&config.writeRegions.length<=700,'Vùng ghi PLC không hợp lệ.');
  try {writeRanges(config.writeRegions);} catch {requireInput(false,'Nhập vùng ghi theo cú pháp D200-D220,R100,M50.');}
  requireInput(input.handshakeAddress===undefined||typeof input.handshakeAddress==='string','Địa chỉ handshake không hợp lệ.');
  config.handshakeAddress=input.handshakeAddress?.trim().toUpperCase()??'';
  config.handshakeValue=input.handshakeValue??0;
  if(config.handshakeAddress) {
    const type=config.handshakeAddress.startsWith('M')?'BOOL':'UINT16';
    requireInput(/^[DRM]/.test(config.handshakeAddress)&&integer(config.handshakeValue,0,type==='BOOL'?1:65535),
      'Handshake cần địa chỉ D/R/M và giá trị sẵn sàng hợp lệ.');
    memoryRequest({address:config.handshakeAddress,type});
  }
  requireInput(['simulation','read-only','read-write'].includes(config.mode)&&typeof config.enabled==='boolean',
    'Chế độ kết nối PLC không hợp lệ.');
  return config;
}
export const isReal=config=>['read-only','read-write'].includes(config?.mode);
export function routing(config) {
  const {network,pc,moduleIo,station,monitoringTimer}=config;
  return {network,pc,moduleIo,station,monitoringTimer};
}

export function tagAddress(address,type) {
  const [device,bitText,...rest]=(typeof address==='string'?address.trim():'').split('.');
  let parsed;
  try {parsed=parseDevice(device);}
  catch {throw new HttpError(400,'Địa chỉ tag vùng thiết bị không hợp lệ.');}
  const bit=bitText===undefined?undefined:Number(bitText);
  requireInput(!rest.length&&(bit===undefined || (type==='BOOL'&&parsed.mode==='word'&&/^\d{1,2}$/.test(bitText)&&integer(bit,0,15)))&&
    (parsed.mode!=='bit'||type==='BOOL'),'Kiểu dữ liệu hoặc chỉ số bit không khớp thiết bị.');
  const count=word32.has(type)?2:1;
  try {buildRead({...parsed,count});}
  catch {throw new HttpError(400,'Vùng nhớ của tag vượt giới hạn đọc.');}
  return {...parsed,count,bit,text:parsed.text+(bit===undefined?'':'.'+bit)};
}
export function tagInput(input,id) {
  requireInput(input&&typeof input==='object'&&!Array.isArray(input)&&identifier(id)&&text(input.name,100,true)&&
    dataTypes.includes(input.type),'Mã, tên hoặc kiểu tag không hợp lệ.');
  const signal=input.signal??'custom';
  requireInput(typeof signal==='string'&&Object.hasOwn(signals,signal),'Tín hiệu telemetry không hợp lệ.');
  const device=tagAddress(input.address,input.type);
  if(signal==='routeSelector') requireInput(device.text==='D20'&&input.type==='UINT16','Tín hiệu chọn tuyến Route dùng D20 UINT16.');
  const interval=input.interval??signals[signal][1],scale=input.scale??1,offset=input.offset??0;
  const wordOrder=input.wordOrder??'low-high',enabled=input.enabled??true;
  const unit=input.unit??'',description=input.description??'',low=input.low??null,high=input.high??null;
  const access=input.access??'read-only';
  requireInput(access==='read-only'||access==='read-write'&&['D','R','M'].includes(device.family)&&device.bit===undefined&&
    (device.family==='M'||input.type!=='BOOL'),'Chỉ cho phép ghi tag D/R dạng word hoặc bit nội M.');
  requireInput(integer(interval,100,60000)&&range(scale,-1e9,1e9)&&range(offset,-1e12,1e12)&&
    ['low-high','high-low'].includes(wordOrder)&&typeof enabled==='boolean'&&text(unit,32)&&text(description,500)&&
    (low===null||range(low,-1e12,1e12))&&(high===null||range(high,-1e12,1e12))&&
    (low===null||high===null||low<=high),'Thông số chuyển đổi, chu kỳ hoặc ngưỡng tag không hợp lệ.');
  return {id,name:input.name.trim(),address:device.text,type:input.type,signal,interval,scale,offset,wordOrder,enabled,access,
    unit,description,low,high};
}
export function decodeTag(tag,device,values,index) {
  let value=values[index];
  if(value===undefined) return null;
  if(tag.type==='BOOL') {
    if(device.bit!==undefined) value=(value>>device.bit)&1;
    const bool=value!==0;
    return tag.scale===1&&tag.offset===0?bool:Number(bool)*tag.scale+tag.offset;
  }
  if(tag.type==='INT16'&&value>=32768) value-=65536;
  if(word32.has(tag.type)) {
    const second=values[index+1];
    if(second===undefined) return null;
    const data=Buffer.alloc(4);
    data.writeUInt16LE(tag.wordOrder==='high-low'?second:value,0);
    data.writeUInt16LE(tag.wordOrder==='high-low'?value:second,2);
    value=tag.type==='FLOAT32'?data.readFloatLE(0):tag.type==='INT32'?data.readInt32LE(0):data.readUInt32LE(0);
  }
  const result=value*tag.scale+tag.offset;
  return Number.isFinite(result)?result:null;
}
export function legacyConfig(plc) {
  return {...connectionInput({...plc,enabled:true,statusFault:-1,statusCharging:-2,pollInterval:200}),legacyRfid:true};
}
export function legacyTags(plc) {
  return [['soc','battery','Mức pin SOC'],['rfid','rfid','RFID hiện tại'],['status','status','Trạng thái AGV']].map(([signal,key,name])=>
    tagInput({name,signal,address:'D'+plc[key],type:'UINT16',unit:signal==='soc'?'%':''},signal));
}
