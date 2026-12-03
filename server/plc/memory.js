import {isIPv4} from 'node:net';
import {parseDevice} from '../slmp.js';
import {requireInput} from '../validate.js';
import {splitWords,encodeRfidArray,encodeActionArray,RFID_START,ACTION_START} from '../../web/programming/encoder.js';

export const loopbackHost=host=>host==='127.0.0.1'||host==='::1';
export function localBrowserHost(host,boundHost='127.0.0.1') {
  try {
    const name=new URL('http://'+host).hostname;
    return ['localhost','127.0.0.1','[::1]'].includes(name)||privateEndpoint(boundHost,1)&&name===boundHost;
  } catch {return false;}
}

const ipv4Number=ip=>ip.split('.').reduce((value,octet)=>((value<<8)|Number(octet))>>>0,0);
export function privateEndpoint(host,port) {
  if(!isIPv4(host)||!Number.isInteger(port)||port<1||port>65535) return false;
  const address=ipv4Number(host);
  const privateAddress=(address>>>24)===10||(address>>>20)===0xac1||(address>>>16)===0xc0a8;
  return privateAddress;
}

export function writeRanges(spec='') {
  if(!spec.trim()) return [];
  return spec.split(',').map(item=>{
    const match=/^([DRM]\d+)(?:-([DRM]\d+))?$/i.exec(item.trim());
    if(!match) throw Error('Invalid PLC range');
    const start=parseDevice(match[1]),end=parseDevice(match[2]??match[1]);
    if(start.family!==end.family||end.address<start.address) throw Error('Invalid PLC range');
    return {family:start.family,start:start.address,end:end.address};
  });
}

const wordTypes=['INT16','UINT16','INT32','UINT32','FLOAT32'];
const doubleWord=type=>['INT32','UINT32','FLOAT32'].includes(type);
export function memoryRequest(input,write=false) {
  let device;
  try {device=parseDevice(input?.address);} catch {}
  const type=input?.type;
  const wordOrder=input?.wordOrder;
  const wordsPerValue=doubleWord(type)?2:1, quantity=input?.quantity??1;
  requireInput(device&&['D','R','M',...(write?[]:['X','Y'])].includes(device.family)&&
    (device.mode==='bit'?type==='BOOL':wordTypes.includes(type))&&
    (!doubleWord(type)||['low-high','high-low'].includes(wordOrder))&&Number.isInteger(quantity)&&quantity>=1&&quantity<=64,
    'D/R dùng kiểu số. M, X và Y dùng BOOL. Chọn Word Order cho kiểu 32 bit và số lượng từ 1 đến 64.');
  const count=quantity*wordsPerValue;
  requireInput(device.address+count-1<=0xffffff,'Địa chỉ vượt giới hạn SLMP.');
  const request={...device,count};
  if(!write) return {request,type,wordOrder,wordsPerValue};
  const values=input.values??[input.value];
  requireInput(Array.isArray(values)&&values.length===quantity,'Số giá trị ghi phải bằng số lượng đã chọn.');
  if(request.family==='D'&&request.address<=20&&request.address+request.count>20) {
    requireInput(request.address===20&&request.count===1&&type==='UINT16'&&Number.isInteger(values[0])&&
      values[0]>=1&&values[0]<=60,'Chọn Route riêng tại D20 UINT16, từ 1 đến 60.');
  }
  return {request,values:values.flatMap(value=>encodeMemory(value,type,wordOrder))};
}

export function encodeMemory(value,type,order) {
  const bounds={INT16:[-32768,32767],UINT16:[0,65535],INT32:[-2147483648,2147483647],UINT32:[0,4294967295]};
  requireInput(type==='BOOL'?typeof value==='boolean':type==='FLOAT32'?Number.isFinite(value)&&Number.isFinite(Math.fround(value)):
    Number.isInteger(value)&&bounds[type]&&value>=bounds[type][0]&&value<=bounds[type][1],
    'Giá trị vượt giới hạn của kiểu dữ liệu.');
  if(!doubleWord(type)) return [Number(value)&65535];
  const data=Buffer.alloc(4);
  if(type==='FLOAT32') data.writeFloatLE(value);
  else if(type==='INT32') data.writeInt32LE(value);
  else data.writeUInt32LE(value);
  return splitWords(data.readUInt32LE(),order);
}

export function routeWriteBatches(route,mapping,cards) {
  const active=new Map(cards.filter(card=>card.active).map(card=>[card.id,card.uid]));
  requireInput(route.steps.length>0&&route.steps.every(step=>active.get(step.rfidId)===step.uid)&&
    ['low-high','high-low'].includes(mapping.wordOrder)&&['preserve','value'].includes(mapping.unused),
    'Cần có bước tuyến, UID đang hoạt động, Word Order và cách xử lý ô trống.');
  let rfids,actions;
  try {rfids=encodeRfidArray(route.steps,mapping);actions=encodeActionArray(route.steps,mapping);}
  catch(error) {requireInput(false,error.message);}
  const batches=[];
  for(const [start,items] of [[RFID_START,rfids],[ACTION_START,actions]]) {
    for(const [i,words] of items.entries()) {
      if(!words) continue;
      const address=start+i*2,last=batches.at(-1);
      if(last&&last.request.address+last.values.length===address) {
        last.values.push(...words);last.request.count=last.values.length;
      } else batches.push({request:{family:'D',mode:'word',address,count:words.length},values:words});
    }
  }
  return batches;
}
