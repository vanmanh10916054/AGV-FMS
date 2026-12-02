import {spawn} from 'node:child_process';
import {EnvironmentError,environment,loadEnvironment,server} from './env.js';

function run() {
  const [mode,...forward] = process.argv.slice(2);
  const dev = mode === 'dev';
  const test = mode === 'test';
  const source = loadEnvironment();
  if (source.DEV_RELOAD === undefined || source.DEV_RELOAD === 'auto') source.DEV_RELOAD = dev ? '1' : '0';
  if (test) {
    const {RUN_INTEGRATION} = environment('test', [], source);
    if (RUN_INTEGRATION === '1') environment('test', ['DATABASE_URL'], source);
  } else {
    environment('app', [], source);
  }

  const child = spawn(process.execPath, test ? ['--test',...forward] :
    [...(dev ? ['--watch','--watch-preserve-output'] : []),'index.js',...forward], {
    cwd: server, stdio: 'inherit', env: source
  });
  child.on('error', () => {console.error('Không thể chạy Node.js.'); process.exitCode = 1;});
  child.on('exit', (code, signal) => {process.exitCode = code ?? (signal === 'SIGINT' ? 130 : 1);});
  for (const signal of ['SIGINT','SIGTERM']) process.on(signal, () => child.kill(signal));
}

try {
  run();
} catch (error) {
  if (!(error instanceof EnvironmentError)) throw error;
  console.error(error.message);
  process.exitCode = 1;
}
