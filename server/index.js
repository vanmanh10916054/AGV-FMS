import express from 'express';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {WebSocket, WebSocketServer} from 'ws';
import {authentication, createApi} from './api.js';
import {createRuntime} from './runtime.js';
import {can} from './store.js';
import {listenerUrl,lockDatabase,migrateDatabase,openDatabase,publishDatabaseOwner,unlockDatabase} from './database.js';
import {registerDevelopment} from './development.js';
import {createMockRouteTransfer} from './programming/mock-transfer.js';
import {createAgvStatuses} from './agv-status.js';
import {createPlcService} from './plc/service.js';
import {localBrowserHost,loopbackHost,privateEndpoint} from './plc/memory.js';
import {EnvironmentError, environment} from '../scripts/env.js';

let config;
try {
  config = environment('app');
} catch (error) {
  if (!(error instanceof EnvironmentError)) throw error;
  console.error(error.message);
  process.exit(1);
}
const {DATABASE_URL, JWT_SECRET, ADMIN_PASSWORD, HOST, PORT} = config;

function allowsBrowser(req) {
  if(HOST!=='0.0.0.0') return localBrowserHost(req.headers.host,HOST);
  const {localAddress,remoteAddress}=req.socket;
  return (loopbackHost(remoteAddress)||privateEndpoint(remoteAddress,1))&&
    localBrowserHost(req.headers.host,localAddress);
}
const stopping=new AbortController();
let stopServer,started=false;
function requestShutdown() {
  stopping.abort();
  void stopServer?.();
}
for(const signal of ['SIGINT','SIGTERM',...(process.platform==='win32'?['SIGBREAK','SIGHUP']:[])]) {
  process.on(signal,requestShutdown);
}
process.on('message',message=>{if(message?.type==='agv:shutdown') requestShutdown();});
if(process.connected) process.on('disconnect',requestShutdown);

const db = openDatabase(DATABASE_URL);
const locks = openDatabase(DATABASE_URL,{max:1});
const safeCode=error=>typeof error?.code==='string'&&/^[A-Z0-9_]{1,32}$/.test(error.code)?error.code:'INTERNAL';
db.on('error',error=>console.error('PostgreSQL:',safeCode(error)));

async function startApplication(lease) {
  const statuses=createAgvStatuses(db);
  await statuses.reload();
  const plc = createPlcService(db,{statuses,endpoints:config.PLC_ALLOWED_ENDPOINTS,
    maxConnections:config.PLC_MAX_CONNECTIONS,maxRequests:config.PLC_MAX_REQUESTS,
    historyInterval:config.PLC_HISTORY_INTERVAL_MS,retentionDays:config.PLC_HISTORY_RETENTION_DAYS});
  stopping.signal.throwIfAborted();
  const runtime = createRuntime(db,plc);
  const authenticate = authentication(db, JWT_SECRET);
  const app = express();
  app.set('env', config.NODE_ENV);
  app.disable('x-powered-by');
  app.use((req,res,next)=>allowsBrowser(req)?next():res.sendStatus(403));
  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; img-src 'self' data: blob:; style-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
      'Referrer-Policy': 'no-referrer'
    });
    next();
  });
  app.use('/api', express.json({limit: '12mb'}), createApi(db, runtime, JWT_SECRET, authenticate,plc,createMockRouteTransfer(),statuses));
  const stopDevelopment=registerDevelopment(app,config.DEV_RELOAD==='1'&&config.NODE_ENV==='development');
  const pdfRoot=new URL('../',import.meta.resolve('pdfjs-dist/build/pdf.mjs'));
  for(const name of ['pdf.min.mjs','pdf.worker.min.mjs']) {
    app.get('/vendor/pdf/'+name,(_req,res)=>res.sendFile(fileURLToPath(new URL('build/'+name,pdfRoot))));
  }
  for(const folder of ['cmaps','standard_fonts','wasm']) {
    app.use('/vendor/pdf/'+folder,express.static(fileURLToPath(new URL(folder+'/',pdfRoot)),{index:false}));
  }
  app.use(express.static(fileURLToPath(new URL('../web', import.meta.url)), {extensions: ['html']}));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error.code === '23505') {
      const detail=error.constraint?.includes('rfid_nodes')?'UID, số thẻ hoặc điểm CAD đã tồn tại trong nhà máy.':
        error.constraint?.includes('routes')?'Số tuyến đã có trong nhóm.':'Mã hoặc tên đã tồn tại.';
      return res.status(409).json({error:detail});
    }
    const status = error.status ?? 500;
    if (status >= 500) console.error('HTTP request failed:',safeCode(error));
    const detail = status === 413 ? 'Tệp hoặc dữ liệu vượt giới hạn tải lên.' :
      status === 400 && error.type === 'entity.parse.failed' ? 'JSON không hợp lệ.' :
      status < 500 ? error.message : 'Lỗi máy chủ.';
    return res.status(status).json({error: detail});
  });

  const server=createServer(app);
  const ws = new WebSocketServer({server, path: '/ws', maxPayload: config.WS_MAX_PAYLOAD_BYTES, perMessageDeflate: false,
    verifyClient:({req})=>allowsBrowser(req)});
  // ws forwards the HTTP listen error. The listening promise handles startup failures.
  ws.on('error',()=>{});
  ws.on('connection', socket => {
    let subscription;
    let authenticating = false;
    let sending = false;
    const deny = () => socket.close(1008, 'Access denied');
    const deadline = setTimeout(() => { if (!subscription) deny(); }, config.WS_AUTH_TIMEOUT_MS);
    socket.on('error', () => socket.terminate());
    socket.on('message', async raw => {
      if (subscription || authenticating) return deny();
      authenticating = true;
      try {
        const {token, factory} = JSON.parse(raw);
        const user = await authenticate(token);
        if (!user || (factory !== undefined && (typeof factory !== 'string' || !can(user, factory)))) return deny();
        if (socket.readyState === WebSocket.OPEN) subscription = {token, factory};
      } catch {
        deny();
      }
    });
    const tick = setInterval(async () => {
      if (!subscription || sending || socket.readyState !== WebSocket.OPEN) return;
      if (socket.bufferedAmount > config.WS_MAX_BUFFERED_BYTES) return socket.terminate();
      sending = true;
      try {
        const {token, factory} = subscription;
        const user = await authenticate(token);
        if (!user || (factory !== undefined && !can(user, factory))) return deny();
        const {rows} = await db.query('SELECT code,mode FROM factories WHERE code=ANY($1)',
          [factory === undefined ? user.factories : [factory]]);
        const vehicles = rows.flatMap(row => runtime.snapshot(row.code, row.mode).vehicles);
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(vehicles));
      } catch {
        deny();
      } finally {
        sending = false;
      }
    }, config.WS_UPDATE_INTERVAL_MS);
    socket.on('close', () => {
      clearInterval(tick);
      clearTimeout(deadline);
    });
  });

  const sockets=new Set();
  server.on('connection',socket=>{
    sockets.add(socket);
    socket.once('close',()=>sockets.delete(socket));
  });
  let drain;
  stopServer=()=>drain??=(async()=>{
    const unpublish=publishDatabaseOwner(lease,'server');
    stopDevelopment();
    const stoppedHttp=new Promise(resolve=>server.close(resolve));
    const stoppedWs=new Promise(resolve=>ws.close(resolve));
    for(const socket of ws.clients) socket.close(1001,'Server shutdown');
    const forceClose=setTimeout(()=>{
      for(const socket of ws.clients) socket.terminate();
      for(const socket of sockets) socket.destroy();
    },1000);
    try {
      await Promise.allSettled([stoppedHttp,stoppedWs,runtime.stop(),plc.stop(),unpublish]);
    } finally {clearTimeout(forceClose);}
  })();

  const ready=once(server,'listening',{signal:stopping.signal});
  server.listen(PORT,HOST);
  await ready;
  stopping.signal.throwIfAborted();
  const address=server.address();
  await publishDatabaseOwner(lease,'server',address);
  stopping.signal.throwIfAborted();
  started=true;
  if(config.LOG_LEVEL==='info') console.log('AGV FMS V0.4.4 listening on port '+address.port+
    ' · PID '+process.pid+' · '+listenerUrl(address));
  server.on('error',error=>{
    console.error('Web server:',safeCode(error));
    process.exitCode=1;
    requestShutdown();
  });
  plc.start();
  runtime.start();
  await once(stopping.signal,'abort');
}

let lease;
try {
  lease=await lockDatabase(locks,{retryMs:10000,role:'server',signal:stopping.signal,onLost:error=>{
    console.error('Khóa PostgreSQL:',safeCode(error));
    process.exitCode=1;
    requestShutdown();
  }});
  await migrateDatabase(db,ADMIN_PASSWORD);
  stopping.signal.throwIfAborted();
  await startApplication(lease);
} catch(error) {
  if(error.code==='AGV_SCHEMA_IN_USE'&&error.owner?.url) {
    console.log(error.message);
    if(process.connected) process.send({type:'agv:already-running'},()=>{});
  } else if(!stopping.signal.aborted) {
    process.exitCode=1;
    console.error(error.code==='AGV_SCHEMA_IN_USE'?error.code+' · '+error.message:
      error.code==='EADDRINUSE'?'Cổng web '+PORT+' đang được sử dụng.':
        'Không thể khởi tạo AGV FMS ('+safeCode(error)+').');
    if(['AGV_SCHEMA_IN_USE','EADDRINUSE'].includes(error.code)&&process.connected) {
      process.send({type:'agv:startup-blocked'},()=>{});
    }
  }
} finally {
  await stopServer?.();
  try {
    await db.end();
    await unlockDatabase(lease);
    if(started&&config.LOG_LEVEL==='info') console.log('AGV FMS stopped · PID '+process.pid);
  } catch(error) {
    console.error('Giải phóng PostgreSQL:',safeCode(error));
    process.exitCode=1;
    await unlockDatabase(lease).catch(()=>{});
  } finally {
    await locks.end();
    if(process.connected) process.disconnect();
  }
}
