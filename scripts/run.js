import {spawn} from 'node:child_process';
import {watch} from 'node:fs';
import {join} from 'node:path';
import {EnvironmentError,environment,loadEnvironment,root,server} from './env.js';

async function run() {
  const [mode,...forward]=process.argv.slice(2);
  const dev=mode==='dev',test=mode==='test';
  const env=loadEnvironment();
  if(env.DEV_RELOAD===undefined||env.DEV_RELOAD==='auto') env.DEV_RELOAD=dev?'1':'0';
  if(test) {
    const {RUN_INTEGRATION}=environment('test',[],env);
    if(RUN_INTEGRATION==='1') environment('test',['DATABASE_URL'],env);
  } else environment('app',[],env);

  let child,exited,stopping=false,changing=false,timer,restartPending=false;
  const watchers=[];
  const launch=()=>{
    const spawned=spawn(process.execPath,test?['--test',...forward]:['index.js',...forward],{
      cwd:server,env,stdio:test?'inherit':['inherit','inherit','inherit','ipc']
    });
    child=spawned;
    exited=new Promise(resolve=>{
      spawned.once('error',()=>{console.error('Không thể chạy Node.js.');resolve(1);});
      spawned.once('exit',(code,signal)=>resolve(code??(signal==='SIGINT'?130:1)));
    });
  };
  function endChild() {
    if(!child||child.exitCode!==null||child.signalCode!==null) return exited;
    const target=child;
    if(target.connected) target.send({type:'agv:shutdown'},()=>{});
    else target.kill();
    const forced=setTimeout(()=>target.kill(),8000);
    return exited.finally(()=>clearTimeout(forced));
  }
  async function restart() {
    if(stopping) return;
    if(changing) {restartPending=true;return;}
    changing=true;
    try {
      await endChild();
      if(!stopping) launch();
    } finally {
      changing=false;
      if(restartPending) {restartPending=false;schedule();}
    }
  }
  function schedule() {
    if(stopping) return;
    clearTimeout(timer);timer=setTimeout(()=>void restart(),180);
  }
  async function stop() {
    if(stopping) return;
    stopping=true;clearTimeout(timer);
    for(const watcher of watchers) watcher.close();
    await endChild();
  }
  for(const signal of ['SIGINT','SIGTERM']) process.on(signal,()=>void stop());
  launch();
  if(!dev) {
    process.exitCode=await exited;
    return;
  }
  for(const directory of ['server','web','scripts']) {
    const watcher=watch(join(root,directory),{recursive:true},(_event,name)=>{
      if(!name||/(^|[\\/])node_modules[\\/]/.test(name)) return;
      if(directory==='web'&&!/^(?:geometry\.js|plc-model\.js|cad[\\/](?:model|navigation)\.js|programming[\\/](?:model|validation|encoder)\.js)$/.test(name)) return;
      if(/\.(?:js|json)$/.test(name)&&!/\.test\.js$/.test(name)) schedule();
    });
    watcher.on('error',()=>console.error('Không thể theo dõi thư mục '+directory+'.'));
    watchers.push(watcher);
  }
}

try {
  await run();
} catch(error) {
  if(!(error instanceof EnvironmentError)) throw error;
  console.error(error.message);
  process.exitCode=1;
}
