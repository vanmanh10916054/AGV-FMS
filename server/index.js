import express from 'express';
import {fileURLToPath} from 'node:url';
import {WebSocket, WebSocketServer} from 'ws';
import {authentication, createApi} from './api.js';
import {createRuntime} from './runtime.js';
import {can} from './store.js';
import {lockDatabase,migrateDatabase,openDatabase,unlockDatabase} from './database.js';
import {registerDevelopment} from './development.js';
import {createMockRouteTransfer} from './programming/mock-transfer.js';
import {createPlcService} from './plc/service.js';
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
const stopping=new AbortController();
let stopServer;
function requestShutdown() {
  stopping.abort();
  void stopServer?.();
}
process.on('SIGINT',requestShutdown);
process.on('SIGTERM',requestShutdown);
process.on('message',message=>{if(message?.type==='agv:shutdown') requestShutdown();});
if(process.connected) process.on('disconnect',requestShutdown);

const db = openDatabase(DATABASE_URL);
const safeCode=error=>typeof error?.code==='string'&&/^[A-Z0-9_]{1,32}$/.test(error.code)?error.code:'INTERNAL';
let lease;
try {
  lease=await lockDatabase(db,{retryMs:3200,signal:stopping.signal});
  await migrateDatabase(db,ADMIN_PASSWORD);
} catch (error) {
  lease?.release(true);
  await db.end();
  if(stopping.signal.aborted) process.exit(0);
  if(error.code==='AGV_SCHEMA_IN_USE') {console.error(error.code+' · '+error.message);process.exit(1);}
  throw Error('Không thể khởi tạo PostgreSQL AGV FMS ('+safeCode(error)+').');
}

const plc = createPlcService(db,{endpoints:config.PLC_ALLOWED_ENDPOINTS,
  readEnabled:config.PLC_MODE==='read-only',
  maxConnections:config.PLC_MAX_CONNECTIONS,maxRequests:config.PLC_MAX_REQUESTS,
  historyInterval:config.PLC_HISTORY_INTERVAL_MS,retentionDays:config.PLC_HISTORY_RETENTION_DAYS});
const runtime = createRuntime(db,plc);
const authenticate = authentication(db, JWT_SECRET);
const app = express();
app.set('env', config.NODE_ENV);
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; img-src 'self' data: blob:; style-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    'Referrer-Policy': 'no-referrer'
  });
  next();
});
app.use('/api', express.json({limit: '12mb'}), createApi(db, runtime, JWT_SECRET, authenticate,plc,createMockRouteTransfer()));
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

const server = app.listen(PORT, HOST, () => {
  if(stopping.signal.aborted) return;
  if (config.LOG_LEVEL === 'info') console.log('AGV FMS V0.4.3 listening on port ' + server.address().port);
  plc.start();
  runtime.start();
});
const ws = new WebSocketServer({server, path: '/ws', maxPayload: config.WS_MAX_PAYLOAD_BYTES, perMessageDeflate: false});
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

let closing = false;
stopServer=async function shutdown() {
  if (closing) return;
  closing = true;
  stopDevelopment();
  const stoppedHttp=new Promise(resolve=>server.close(resolve));
  server.closeAllConnections();
  for (const socket of ws.clients) socket.terminate();
  const stoppedWs=new Promise(resolve=>ws.close(resolve));
  try {
    await Promise.allSettled([stoppedHttp,stoppedWs,runtime.stop(),plc.stop()]);
    await unlockDatabase(lease);
  } catch(error) {
    console.error('Giải phóng PostgreSQL:',safeCode(error));
    process.exitCode=1;
  } finally {
    await db.end();
    if(process.connected) process.disconnect();
  }
};
lease.on('error', error => {
  console.error('Database lease:', safeCode(error));
  process.exitCode = 1;
  requestShutdown();
});
server.on('error', error => {
  console.error(error.code==='EADDRINUSE'?'Cổng web '+PORT+' đang được sử dụng.':'Web server: '+safeCode(error));
  process.exitCode = 1;
  requestShutdown();
});
if(stopping.signal.aborted) void stopServer();
