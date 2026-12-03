import {createServer} from 'node:net';
import {setTimeout as delay} from 'node:timers/promises';
import {once} from 'node:events';
import {pathToFileURL} from 'node:url';
import {EnvironmentError, environment} from '../../scripts/env.js';
import {devices,maxRead} from '../slmp.js';

export async function mockPlc(options={}) {
  const frames=[],sockets=new Set(),words=new Map(),bits=new Map();
  const families=new Map(Object.entries(devices).map(([family,device])=>[device.code,family]));
  const server=createServer(socket=>{
    sockets.add(socket);
    socket.on('error',()=>{});
    socket.on('close',()=>sockets.delete(socket));
    let pending=Buffer.alloc(0);
    socket.on('data',chunk=>{
      pending=Buffer.concat([pending,chunk]);
      while(pending.length>=9) {
        const length=pending.readUInt16LE(7);
        if(length<12||length>1932) return socket.destroy();
        if(pending.length<9+length) return;
        const request=pending.subarray(0,9+length);
        pending=pending.subarray(9+length);
        void respond(socket,request).catch(()=>socket.destroy());
      }
    });
  });
  let connections=0;
  server.on('connection',()=>{connections++;});

  async function respond(socket,request) {
    const family=families.get(request[18]);
    const command=request.readUInt16LE(11),subcommand=request.readUInt16LE(13);
    const address=request.readUIntLE(15,3),count=request.readUInt16LE(19);
    const frame={family,command,subcommand,address,count,connection:connections};
    frames.push(frame);
    const policy=options.respond?.(frame)??{};
    if(policy.drop) return;
    const bit=subcommand===1;
    const write=command===0x1401&&options.allowWrites===true;
    const dataSize=bit?Math.ceil(count/2):count*2;
    const valid=request.readUInt16LE(0)===0x0050&&(command===0x0401||write)&&
      request.length===21+(write?dataSize:0)&&[0,1].includes(subcommand)&&
      family&&(!bit||devices[family].bit)&&count>0&&count<=(bit?maxRead.bit:maxRead.word);
    const endCode=valid?(policy.endCode??0):0xc059;
    const payload=endCode||write?Buffer.alloc(0):Buffer.alloc(dataSize);
    if(!endCode&&write&&!policy.ignoreWrite) for(let i=0;i<count;i++) {
      if(bit) bits.set(family+(address+i),i%2?request[21+(i>>1)]&15:request[21+(i>>1)]>>4);
      else words.set(family+(address+i),request.readUInt16LE(21+2*i));
    }
    if(!endCode&&!write) for(let i=0;i<count;i++) {
      if(bit) payload[i>>1]|=(bits.get(family+(address+i))??0)<<(i%2?0:4);
      else if(devices[family].bit) {
        let word=0;
        for(let j=0;j<16;j++) word|=(bits.get(family+(address+16*i+j))??0)<<j;
        payload.writeUInt16LE(word,i*2);
      } else payload.writeUInt16LE(words.get(family+(address+i))??0,i*2);
    }
    const header=Buffer.alloc(11);
    header.writeUInt16LE(0x00d0,0);
    request.copy(header,2,2,7);
    header.writeUInt16LE(2+payload.length,7);
    header.writeUInt16LE(endCode,9);
    let response=Buffer.concat([header,payload]);
    if(policy.duplicate) response=Buffer.concat([response,response]);
    if(policy.latency) await delay(policy.latency);
    if(policy.fragment) {
      for(let i=0;i<response.length;i+=policy.fragment) {
        if(socket.destroyed) return;
        socket.write(response.subarray(i,i+policy.fragment));
        await delay(2);
      }
    } else if(!socket.destroyed) socket.write(response);
  }

  server.listen(options.port??0,'127.0.0.1');
  await once(server,'listening');
  return {port:server.address().port,frames,get connections(){return connections;},
    setWord:(family,address,value)=>words.set(family+address,value&65535),
    setBit:(family,address,value)=>bits.set(family+address,value?1:0),
    disconnect:()=>{for(const socket of sockets) socket.destroy();},
    close:async()=>{for(const socket of sockets) socket.destroy();await new Promise(resolve=>server.close(resolve));}};
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url) {
  let port;
  try {
    port=environment('mock').MOCK_PLC_PORT;
  } catch (error) {
    if (!(error instanceof EnvironmentError)) throw error;
    console.error(error.message);
    process.exit(1);
  }
  const mock=await mockPlc({port});
  mock.setWord('D',9000,78);mock.setWord('D',9001,2);mock.setWord('D',9002,0);
  mock.setWord('D',9010,2);mock.setWord('D',9011,0);
  mock.setWord('D',9003,0);mock.setBit('M',10,0);
  let heartbeat=0;
  const timer=setInterval(()=>mock.setWord('D',9004,++heartbeat),350);
  console.log('Mock SLMP Binary 3E (loopback), port '+mock.port);
  for(const signal of ['SIGINT','SIGTERM']) process.on(signal,async()=>{clearInterval(timer);await mock.close();});
}
