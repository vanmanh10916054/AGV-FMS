import {spawnSync} from 'node:child_process';
import {existsSync,mkdirSync,readdirSync} from 'node:fs';
import {resolve,dirname,join} from 'node:path';
import {EnvironmentError,environment,root} from './env.js';
import {databaseFingerprint,lockDatabase,migrateDatabase,openDatabase,unlockDatabase} from '../server/database.js';
import {seedFactoryProgramming} from '../server/programming/store.js';
import {seedRoutes} from '../server/programming/routes-store.js';
import {transaction} from '../server/store.js';

const [operation,filename]=process.argv.slice(2);
const migration=['init','migrate','seed'].includes(operation);
const stopping=new AbortController();
if(migration) for(const signal of ['SIGINT','SIGTERM',...(process.platform==='win32'?['SIGBREAK']:[])]) {
  process.on(signal,()=>stopping.abort());
}
function pgBinary(name,bin) {
  if(bin) return join(bin,process.platform==='win32'?name+'.exe':name);
  if(process.platform!=='win32') return name;
  if(!process.env.ProgramFiles) return name+'.exe';
  const base=join(process.env.ProgramFiles,'PostgreSQL');
  if(existsSync(base)) {
    const version=readdirSync(base).sort((a,b)=>Number(b)-Number(a)).find(item=>existsSync(join(base,item,'bin',name+'.exe')));
    if(version) return join(base,version,'bin',name+'.exe');
  }
  return name+'.exe';
}
class CommandError extends Error {}
function pgCommand(tool,args,env,bin) {
  const result=spawnSync(pgBinary(tool,bin),args,{env,stdio:'ignore'});
  if(result.error?.code==='ENOENT') throw new CommandError('Chưa tìm thấy '+tool+'. Cài PostgreSQL Native hoặc đặt PG_BIN.');
  if(result.status!==0) throw new CommandError(tool+' thất bại ('+(result.status??'PROCESS')+'). Kiểm tra quyền, file dump và database đích.');
}
const fromUrl=url=>({...process.env,PGHOST:url.hostname.replace(/^\[|\]$/g,''),PGPORT:url.port||'5432',
  PGDATABASE:decodeURIComponent(url.pathname.slice(1)),PGUSER:decodeURIComponent(url.username),
  PGPASSWORD:decodeURIComponent(url.password),PGCONNECT_TIMEOUT:'5',PGSSLMODE:url.searchParams.get('sslmode')||'prefer'});

async function main() {
  const {DATABASE_URL,DATABASE_ADMIN_URL,PG_BIN,ADMIN_PASSWORD}=environment('database',[
    ...(migration?['ADMIN_PASSWORD']:[]),...(operation==='init'?['DATABASE_ADMIN_URL']:[])
  ]);
  const url=new URL(DATABASE_URL);
  const appDb=openDatabase(DATABASE_URL);
  try {
    if(operation==='check') {
      const {rows:[row]}=await appDb.query("SELECT current_setting('server_version') AS version,inet_server_port() AS port");
      console.log(JSON.stringify({serverVersion:row.version,port:row.port,...await databaseFingerprint(appDb)}));
    } else if(migration) {
      stopping.signal.throwIfAborted();
      if(operation==='init'&&DATABASE_ADMIN_URL) {
        const adminUrl=new URL(DATABASE_ADMIN_URL);
        if(adminUrl.hostname!==url.hostname||(adminUrl.port||'5432')!==(url.port||'5432')) throw new CommandError('DATABASE_ADMIN_URL phải cùng máy chủ và cổng PostgreSQL.');
        const dbName=decodeURIComponent(url.pathname.slice(1)),owner=decodeURIComponent(url.username);
        const quote=value=>'"'+value.replaceAll('"','""')+'"';
        if(!dbName||!owner||[dbName,owner].some(value=>value.includes('\0')||Buffer.byteLength(value)>63)) throw new CommandError('Tên database hoặc role không hợp lệ.');
        const admin=openDatabase(adminUrl.href);
        try {
          if(!(await admin.query('SELECT 1 FROM pg_database WHERE datname=$1',[dbName])).rowCount) {
            await admin.query('CREATE DATABASE '+quote(dbName)+' OWNER '+quote(owner));
          }
        } finally {await admin.end();}
      }
      const lease=await lockDatabase(appDb,{retryMs:5000,signal:stopping.signal,role:'migration',onLost:()=>stopping.abort()});
      try {
        await migrateDatabase(appDb,ADMIN_PASSWORD);
        stopping.signal.throwIfAborted();
        if(operation==='seed') await transaction(appDb,async client=>{
          const {rows}=await client.query('SELECT factory FROM layouts ORDER BY factory');
          for(const row of rows) {
            await seedFactoryProgramming(client,row.factory);
            await seedRoutes(client,row.factory);
          }
        });
      }
      finally {await unlockDatabase(lease);}
      console.log('Đã chạy migration và seed mặc định theo cách có thể chạy lại.');
    } else if(operation==='backup') {
      const path=resolve(filename??join(root,'backups','agv-'+new Date().toISOString().replace(/[:.]/g,'-')+'.dump'));
      if(existsSync(path)) throw new CommandError('Đường dẫn backup đã tồn tại.');
      mkdirSync(dirname(path),{recursive:true});
      const env=fromUrl(url);
      pgCommand('pg_dump',['-Fc','--no-password','--file',path],env,PG_BIN);
      pgCommand('pg_restore',['--list',path],env,PG_BIN);
      pgCommand('pg_restore',['--file',process.platform==='win32'?'NUL':'/dev/null',path],env,PG_BIN);
      console.log('Archive hợp lệ: '+path);
    } else if(operation==='restore') {
      if(!filename) throw new CommandError('Chỉ định file backup bằng npm run db:restore -- <file.dump>.');
      const path=resolve(filename);
      if(!existsSync(path)) throw new CommandError('Không tìm thấy file backup.');
      const {rows:[result]}=await appDb.query(`SELECT COUNT(*)::int AS count FROM information_schema.tables
        WHERE table_schema NOT IN ('pg_catalog','information_schema') AND table_type='BASE TABLE'`);
      if(result.count) throw new CommandError('Database đích cần trống. Dữ liệu đang có được giữ nguyên.');
      const env=fromUrl(url);
      pgCommand('pg_restore',['--list',path],env,PG_BIN);
      pgCommand('pg_restore',['--dbname',env.PGDATABASE,'--no-password','--no-owner','--no-acl',
        '--single-transaction','--exit-on-error',path],env,PG_BIN);
      console.log(JSON.stringify({restored:true,...await databaseFingerprint(appDb)}));
    } else throw new CommandError('Thao tác database không hợp lệ.');
  } finally {await appDb.end();}
}
main().catch(error=>{
  if(error.name==='AbortError') return;
  const known=new Set(['AGV_SCHEMA_IN_USE','AGV_ADMIN_PASSWORD']);
  const code=typeof error.code==='string'&&/^[A-Z0-9_]{1,32}$/.test(error.code)?error.code:'INTERNAL';
  console.error(error instanceof EnvironmentError||error instanceof CommandError||known.has(code)?error.message:
    'PostgreSQL không sẵn sàng ('+code+'). Kiểm tra PostgreSQL Native và DATABASE_URL.');
  process.exitCode=1;
});
