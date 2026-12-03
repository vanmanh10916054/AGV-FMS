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

  let current,stopping=false,changing=false,timer,restartPending=false;
  const watchers=[];
  function closeWatchers() {
    stopping=true;
    clearTimeout(timer);
    for(const watcher of watchers.splice(0)) watcher.close();
  }
  function launch() {
    const child=spawn(process.execPath,test?['--test',...forward]:['index.js',...forward],{
      cwd:server,env,stdio:test?'inherit':['inherit','inherit','inherit','ipc']
    });
    const exited=new Promise(resolve=>{
      child.once('error',()=>console.error('Không thể chạy Node.js.'));
      child.once('close',(code,signal)=>resolve(code??(signal==='SIGINT'?130:1)));
    });
    const instance={child,exited};
    current=instance;
    child.on('message',message=>{
      const blocked=['agv:already-running','agv:startup-blocked'].includes(message?.type);
      if(instance===current&&blocked) {
        closeWatchers();
        void exited.then(code=>{process.exitCode=code;});
      }
    });
    return instance;
  }
  function endChild(instance=current) {
    if(!instance) return;
    const {child,exited}=instance;
    if(child.exitCode!==null||child.signalCode!==null) return exited;
    if(instance.shutdown) return instance.shutdown;
    if(child.connected) child.send({type:'agv:shutdown'},()=>{});
    else if(test) child.kill();
    const forced=setTimeout(()=>{
      if(child.exitCode===null&&child.signalCode===null) {
        console.error('Node.js PID '+child.pid+' quá thời gian tắt. Đang kết thúc phiên cũ.');
        child.kill();
      }
    },8500);
    instance.shutdown=exited.finally(()=>clearTimeout(forced));
    return instance.shutdown;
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
    closeWatchers();
    await endChild();
  }
  for(const signal of ['SIGINT','SIGTERM',...(process.platform==='win32'?['SIGBREAK','SIGHUP']:[])]) {
    process.on(signal,()=>void stop());
  }
  const first=launch();
  if(!dev) {
    process.exitCode=await first.exited;
    return;
  }
  for(const directory of ['server','web','scripts']) {
    const watcher=watch(join(root,directory),{recursive:true},(_event,name)=>{
      if(!name||/(^|[\\/])node_modules[\\/]/.test(name)) return;
      if(directory==='web'&&!/^(?:geometry\.js|plc-model\.js|cad[\\/](?:model|navigation|edit)\.js|programming[\\/](?:model|validation|encoder|route-geometry)\.js)$/.test(name)) return;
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
