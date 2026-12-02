import pg from 'pg';
import {spawnSync} from 'node:child_process';
import {existsSync,mkdirSync,readdirSync} from 'node:fs';
import {resolve,dirname,join} from 'node:path';
import {loadEnvironment,root} from './env.js';
import {databaseFingerprint,lockDatabase,migrateDatabase} from '../server/database.js';

loadEnvironment();
const [operation,filename]=process.argv.slice(2);
function pgBinary(name) {
  if(process.platform!=='win32') return name;
  if(process.env.PG_BIN) return join(process.env.PG_BIN,name+'.exe');
  const base=join(process.env.ProgramFiles??'C:\\Program Files','PostgreSQL');
  if(existsSync(base)) {
    const version=readdirSync(base).sort((a,b)=>Number(b)-Number(a)).find(item=>existsSync(join(base,item,'bin',name+'.exe')));
    if(version) return join(base,version,'bin',name+'.exe');
  }
  return name+'.exe';
}
function connection() {
  const value=process.env.DATABASE_URL;
  if(!value) throw Error('Cần DATABASE_URL trong .env hoặc .env.local.');
  let url;
  try {url=new URL(value);}
  catch {throw Error('DATABASE_URL không hợp lệ.');}
  if(!['postgres:','postgresql:'].includes(url.protocol)||!url.hostname||!url.pathname.slice(1)) throw Error('Cần URL PostgreSQL có host và database.');
  return {url,value};
}
function pgCommand(tool,args,type,allowOutput=false) {
  const result=spawnSync(pgBinary(tool),args,{env:type,stdio:allowOutput?'inherit':['ignore','ignore','ignore']});
  if(result.error?.code==='ENOENT') throw Error('Chưa tìm thấy '+tool+'. Cài PostgreSQL Windows hoặc đặt PG_BIN.');
  if(result.status!==0) throw Error(tool+' thất bại ('+(result.status??'PROCESS')+'). Kiểm tra quyền, file dump và database đích.');
}
const fromUrl=url=>({...process.env,PGHOST:url.hostname.replace(/^\[|\]$/g,''),PGPORT:url.port||'5432',
  PGDATABASE:decodeURIComponent(url.pathname.slice(1)),PGUSER:decodeURIComponent(url.username),
  PGPASSWORD:decodeURIComponent(url.password),PGCONNECT_TIMEOUT:'5',PGSSLMODE:url.searchParams.get('sslmode')||'prefer'});

async function main() {
  const {url,value}=connection();
  const appDb=new pg.Pool({connectionString:value,connectionTimeoutMillis:5000});
  try {
    if(operation==='check') {
      const {rows:[row]}=await appDb.query("SELECT current_setting('server_version') AS version,inet_server_port() AS port");
      console.log(JSON.stringify({serverVersion:row.version,port:row.port,...await databaseFingerprint(appDb)}));
    } else if(['init','migrate','seed'].includes(operation)) {
      const lease=await lockDatabase(appDb);
      try {await migrateDatabase(appDb,process.env.ADMIN_PASSWORD);}
      finally {lease.release(true);}
      console.log('Đã chạy migration và seed mặc định theo cách có thể chạy lại.');
    } else if(operation==='backup') {
      const path=resolve(filename??join(root,'backups','agv-'+new Date().toISOString().replace(/[:.]/g,'-')+'.dump'));
      if(existsSync(path)) throw Error('Đường dẫn backup đã tồn tại.');
      mkdirSync(dirname(path),{recursive:true});
      const env=fromUrl(url);
      pgCommand('pg_dump',['-Fc','--no-password','--file',path],env);
      pgCommand('pg_restore',['--list',path],env);
      pgCommand('pg_restore',['--file',process.platform==='win32'?'NUL':'/dev/null',path],env);
      console.log('Archive hợp lệ: '+path);
    } else if(operation==='restore') {
      if(!filename) throw Error('Chỉ định file backup bằng npm run db:restore -- <file.dump>.');
      const path=resolve(filename);
      if(!existsSync(path)) throw Error('Không tìm thấy file backup.');
      const {rows:[result]}=await appDb.query(`SELECT COUNT(*)::int AS count FROM information_schema.tables
        WHERE table_schema NOT IN ('pg_catalog','information_schema') AND table_type='BASE TABLE'`);
      if(result.count) throw Error('Database đích cần trống. Dữ liệu đang có được giữ nguyên.');
      const env=fromUrl(url);
      pgCommand('pg_restore',['--list',path],env);
      pgCommand('pg_restore',['--dbname',env.PGDATABASE,'--no-password','--no-owner','--no-acl',
        '--single-transaction','--exit-on-error',path],env);
      console.log(JSON.stringify({restored:true,...await databaseFingerprint(appDb)}));
    } else throw Error('Thao tác database không hợp lệ.');
  } finally {await appDb.end();}
}
main().catch(error=>{
  const known=new Set(['AGV_SCHEMA_IN_USE','AGV_ADMIN_PASSWORD']);
  console.error(error.code&&!known.has(error.code)?'PostgreSQL không sẵn sàng ('+error.code+'). Kiểm tra service và DATABASE_URL.':error.message);
  process.exitCode=1;
});
