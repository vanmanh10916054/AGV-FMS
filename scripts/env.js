import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';

export const root=fileURLToPath(new URL('../',import.meta.url));
export const server=join(root,'server');

export function loadEnvironment() {
  for(const path of [join(root,'.env.local'),join(root,'.env'),join(server,'.env')]) {
    if(existsSync(path)) process.loadEnvFile(path);
  }
  process.env.NODE_ENV??='development';
  process.env.PORT??='3000';
  process.env.HOST??='127.0.0.1';
  process.env.PLC_MODE??='simulation';
  process.env.PLC_WRITE_ENABLED??='false';
}
