import {readdirSync} from 'node:fs';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {root} from './env.js';

let count=0,failed=false;
function check(folder) {
  for(const item of readdirSync(folder,{withFileTypes:true})) {
    if(item.name==='node_modules') continue;
    const path=join(folder,item.name);
    if(item.isDirectory()) check(path);
    else if(item.name.endsWith('.js')) {
      count++;
      const result=spawnSync(process.execPath,['--check',path],{stdio:'inherit'});
      if(result.status!==0) failed=true;
    }
  }
}
for(const name of ['server','web','scripts']) check(join(root,name));
console.log('JavaScript kiểm tra: '+count);
process.exitCode=Number(failed);
