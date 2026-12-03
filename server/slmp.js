import {createConnection} from 'node:net';

export const devices=Object.freeze({
  D:{code:0xa8,radix:10},R:{code:0xaf,radix:10},SD:{code:0xa9,radix:10},W:{code:0xb4,radix:16},
  M:{code:0x90,radix:10,bit:true},SM:{code:0x91,radix:10,bit:true},
  X:{code:0x9c,radix:8,bit:true},Y:{code:0x9d,radix:8,bit:true},B:{code:0xa0,radix:16,bit:true}
});
export const routeDefaults={network:0,pc:255,moduleIo:1023,station:0,monitoringTimer:16};
export const maxRead={word:960,bit:3584};
const MAX_ADDRESS=0xffffff;
const ranges={network:255,pc:255,moduleIo:65535,station:255,monitoringTimer:65535};
const inRange=(value,min,max)=>Number.isInteger(value)&&value>=min&&value<=max;

export class SlmpError extends Error {
  constructor(code,message,endCode) {super(message);this.code=code;this.endCode=endCode;}
}

export function parseDevice(text) {
  const match=/^(SD|SM|[DRWMXYB])([0-9A-F]{1,8})$/i.exec(typeof text==='string'?text.trim():'');
  if(!match) throw new SlmpError('DEVICE','Địa chỉ vùng thiết bị SLMP không hợp lệ.');
  const family=match[1].toUpperCase();
  const device=devices[family],digits=match[2].toUpperCase();
  const allowed={8:/^[0-7]+$/,10:/^\d+$/,16:/^[0-9A-F]+$/};
  const address=Number.parseInt(digits,device.radix);
  if(!allowed[device.radix].test(digits)||!inRange(address,0,MAX_ADDRESS)) throw new SlmpError('DEVICE','Chỉ số thiết bị vượt giới hạn.');
  return {family,address,mode:device.bit?'bit':'word',text:family+address.toString(device.radix).toUpperCase()};
}

export function buildRead({family,address,count,mode},routing={}) {
  const device=Object.hasOwn(devices,family)?devices[family]:undefined;
  const validMode=mode==='word'||mode==='bit';
  const width=mode==='word'&&device?.bit?16:1;
  if(!device||!validMode||(mode==='bit'&&!device.bit)||!inRange(count,1,maxRead[mode])||
    !inRange(address,0,MAX_ADDRESS)||address+count*width-1>MAX_ADDRESS) {
    throw new SlmpError('DEVICE','Vùng thiết bị hoặc số điểm đọc không hợp lệ.');
  }
  const route={...routeDefaults,...routing};
  for(const [key,max] of Object.entries(ranges)) if(!inRange(route[key],0,max)) {
    throw new SlmpError('ROUTING','Thông số định tuyến SLMP không hợp lệ.');
  }
  const frame=Buffer.alloc(21);
  frame.writeUInt16LE(0x0050,0);
  frame[2]=route.network;frame[3]=route.pc;frame.writeUInt16LE(route.moduleIo,4);frame[6]=route.station;
  frame.writeUInt16LE(12,7);frame.writeUInt16LE(route.monitoringTimer,9);
  frame.writeUInt16LE(0x0401,11);frame.writeUInt16LE(mode==='bit'?1:0,13);
  frame.writeUIntLE(address,15,3);frame[18]=device.code;frame.writeUInt16LE(count,19);
  return frame;
}

export function buildWrite(request,values,routing) {
  const {family,mode,count}=request;
  if(!(family==='M'?mode==='bit':['D','R'].includes(family)&&mode==='word')||
    !Array.isArray(values)||values.length!==count||!values.every(value=>inRange(value,0,mode==='bit'?1:65535))) {
    throw new SlmpError('DEVICE','Dữ liệu ghi D/R/M không hợp lệ.');
  }
  const header=buildRead(request,routing);
  const payload=Buffer.alloc(mode==='bit'?Math.ceil(count/2):count*2);
  values.forEach((value,i)=>{
    if(mode==='bit') payload[i>>1]|=i%2?value:value<<4;
    else payload.writeUInt16LE(value,2*i);
  });
  header.writeUInt16LE(12+payload.length,7);
  header.writeUInt16LE(0x1401,11);
  return Buffer.concat([header,payload]);
}

function decodeResponse(frame,request,write) {
  const endCode=frame.readUInt16LE(9);
  if(endCode) throw new SlmpError('END_CODE','PLC trả mã kết thúc SLMP.',endCode);
  const data=frame.subarray(11);
  if(write) {
    if(data.length) throw new SlmpError('FRAME','Phản hồi ghi có payload ngoài dự kiến.');
    return [];
  }
  const {mode,count}=request;
  if(data.length!==(mode==='bit'?Math.ceil(count/2):count*2)) throw new SlmpError('FRAME','Độ dài payload SLMP sai.');
  if(mode==='word') return Array.from({length:count},(_,i)=>data.readUInt16LE(i*2));
  return Array.from({length:count},(_,i)=>{
    const byte=data[i>>1];
    const bit=i%2?byte&15:byte>>4;
    if(bit>1) throw new SlmpError('FRAME','Mã bit SLMP sai.');
    return bit;
  });
}

export class SlmpClient {
  #config;
  #socket;
  #request;
  #buffer=Buffer.alloc(0);
  #connectTimer;
  #readTimer;
  #metrics={state:'disconnected',requests:0,timeouts:0,errors:0,reconnects:0,connections:0,
    successfulReads:0,failedReads:0,successfulWrites:0,failedWrites:0,responseMs:null,lastEndCode:null,lastUpdate:null,lastError:null};

  constructor(config) {this.#config={connectTimeout:1000,readTimeout:1000,...config};}
  get connected() {return this.#metrics.state==='connected';}
  get open() {return Boolean(this.#socket);}
  diagnostics() {return {...this.#metrics};}

  async read(request,{connectedOnly=false}={}) {
    return this.#exchange(request,buildRead(request,this.#config.routing),false,connectedOnly);
  }

  async write(request,values) {
    if(this.#config.writeEnabled!==true) throw new SlmpError('WRITE_DISABLED','Không được phép ghi.');
    return this.#exchange(request,buildWrite(request,values,this.#config.routing),true,true);
  }

  #exchange(request,frame,write,connectedOnly) {
    if(connectedOnly&&!this.connected) throw new SlmpError('DISCONNECTED','Kết nối đã ngắt.');
    if(this.#request) throw new SlmpError('BUSY','Kết nối đã có yêu cầu chờ.');
    return new Promise((resolve,reject)=>{
      this.#request={request,frame,write,resolve,reject};
      if(this.connected) this.#send();
      else this.#connect();
    });
  }

  close() {
    this.#fail(new SlmpError('CLOSED','Kết nối SLMP đã đóng.'),false);
  }

  #connect() {
    const {host,port,connectTimeout}=this.#config;
    const socket=createConnection({host,port});
    this.#socket=socket;
    this.#metrics.state='connecting';
    socket.setNoDelay(true);
    socket.setKeepAlive(true,10000);
    this.#connectTimer=setTimeout(()=>{
      if(this.#socket===socket) this.#fail(new SlmpError('CONNECT_TIMEOUT','Kết nối TCP quá thời gian.'));
    },connectTimeout);
    socket.on('connect',()=>{
      if(this.#socket!==socket) return;
      clearTimeout(this.#connectTimer);
      if(this.#metrics.connections++) this.#metrics.reconnects++;
      this.#metrics.state='connected';
      this.#send();
    });
    socket.on('data',chunk=>{if(this.#socket===socket) this.#receive(chunk);});
    socket.on('error',()=>{if(this.#socket===socket) this.#fail(new SlmpError('TRANSPORT','Lỗi kết nối TCP.'));});
    socket.on('end',()=>{if(this.#socket===socket) this.#fail(new SlmpError('DISCONNECTED','PLC đã đóng kết nối.'));});
    socket.on('close',()=>{if(this.#socket===socket) this.#fail(new SlmpError('DISCONNECTED','Kết nối TCP đã ngắt.'));});
  }

  #send() {
    const job=this.#request;
    job.started=performance.now();
    this.#metrics.requests++;
    this.#readTimer=setTimeout(()=>this.#fail(new SlmpError('READ_TIMEOUT','Phản hồi SLMP quá thời gian.')),this.#config.readTimeout);
    this.#socket.write(job.frame);
  }

  #receive(chunk) {
    if(chunk.length+this.#buffer.length>65536) return this.#fail(new SlmpError('FRAME','Buffer SLMP vượt giới hạn.'));
    this.#buffer=Buffer.concat([this.#buffer,chunk]);
    while(this.#buffer.length>=9) {
      const job=this.#request;
      const size=this.#buffer.readUInt16LE(7);
      if(!job||this.#buffer.readUInt16LE(0)!==0x00d0||
        !this.#buffer.subarray(2,7).equals(job.frame.subarray(2,7))||size<2||size>4096) {
        return this.#fail(new SlmpError('FRAME','Header hoặc routing phản hồi SLMP sai.'));
      }
      if(this.#buffer.length<9+size) return;
      const frame=this.#buffer.subarray(0,9+size);
      this.#buffer=this.#buffer.subarray(9+size);
      this.#metrics.responseMs=Math.round((performance.now()-job.started)*10)/10;
      this.#metrics.lastUpdate=Date.now();
      this.#metrics.lastEndCode=frame.readUInt16LE(9);
      clearTimeout(this.#readTimer);
      try {
        const data=decodeResponse(frame,job.request,job.write);
        this.#request=undefined;
        if(job.write) this.#metrics.successfulWrites++;
        else this.#metrics.successfulReads++;
        this.#metrics.lastError=null;
        job.resolve(data);
      } catch(error) {
        if(error.code!=='END_CODE') return this.#fail(error);
        this.#request=undefined;
        this.#metrics.errors++;
        if(job.write) this.#metrics.failedWrites++;
        else this.#metrics.failedReads++;
        this.#metrics.lastError=error.code;
        job.reject(error);
      }
    }
    if(!this.#request&&this.#buffer.length) this.#fail(new SlmpError('FRAME','Dữ liệu SLMP không có yêu cầu tương ứng.'));
  }

  #fail(error,count=true) {
    const socket=this.#socket;
    this.#socket=undefined;
    this.#buffer=Buffer.alloc(0);
    clearTimeout(this.#connectTimer);clearTimeout(this.#readTimer);
    this.#metrics.state='disconnected';
    if(count) {
      this.#metrics.errors++;
      if(this.#request?.write) this.#metrics.failedWrites++;
      else if(this.#request) this.#metrics.failedReads++;
      this.#metrics.lastError=error.code;
      if(error.code.endsWith('_TIMEOUT')) this.#metrics.timeouts++;
    }
    socket?.destroy();
    const job=this.#request;
    this.#request=undefined;
    job?.reject(error);
  }
}

