import {spawn} from 'node:child_process';
import {loadEnvironment,server} from './env.js';

loadEnvironment();
const [mode,...forward]=process.argv.slice(2);
const dev=mode==='dev';
const test=mode==='test';
const child=spawn(process.execPath,test?['--test',...forward]:
  [...(dev?['--watch','--watch-preserve-output']:[]),'index.js',...forward],{
    cwd:server,stdio:'inherit',env:{...process.env,DEV_RELOAD:dev?'1':'0'}
  });
child.on('error',()=>{console.error('Không thể chạy Node.js.');process.exitCode=1;});
child.on('exit',(code,signal)=>{process.exitCode=code??(signal==='SIGINT'?130:1);});
for(const signal of ['SIGINT','SIGTERM']) process.on(signal,()=>child.kill(signal));
