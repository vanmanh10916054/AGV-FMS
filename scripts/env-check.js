import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {parseEnv} from 'node:util';
import {EnvironmentError, environmentKeys, optionalFileKeys, fileEnvironment, loadEnvironment, readEnvFile, root, validateEnvironment} from './env.js';

const path = join(root, '.env');
const example = join(root, '.env.example');

function checkKeys(name, values) {
  if (!values) throw new EnvironmentError(['Thiếu tệp ' + name + '.']);
  const missing = environmentKeys.filter(key => !Object.hasOwn(values, key)&&!(name==='.env'&&optionalFileKeys.includes(key)));
  const extra = Object.keys(values).filter(key => !environmentKeys.includes(key));
  if (missing.length || extra.length) {
    // Only allow project keys in diagnostics. Unknown assignments can contain typos or secrets.
    throw new EnvironmentError([
      ...(missing.length ? [name + ' thiếu: ' + missing.join(', ') + '.'] : []),
      ...(extra.length ? [name + ' có ' + extra.length + ' biến ngoài danh mục.'] : [])
    ]);
  }
}

function migrate() {
  if (readEnvFile(path)) throw new EnvironmentError(['.env đã tồn tại. Lệnh hợp nhất chỉ tạo tệp mới.']);
  const previous = fileEnvironment();
  const examples = readEnvFile(example);
  checkKeys('.env.example', examples);
  const extra = Object.keys(previous).filter(key => !environmentKeys.includes(key));
  if (extra.length) throw new EnvironmentError(['Cấu hình cũ có ' + extra.length + ' biến ngoài danh mục. Hãy đối chiếu trước khi hợp nhất.']);
  const source = {...examples, ...previous};
  if (!Object.hasOwn(previous, 'PLC_MAX_REQUESTS') && Object.hasOwn(previous, 'PLC_MAX_CONNECTIONS')) {
    source.PLC_MAX_REQUESTS = String(Math.min(8, Number(previous.PLC_MAX_CONNECTIONS)));
  }
  validateEnvironment(source);
  const template = readFileSync(example, 'utf8').replace(/^\uFEFF/, '');
  const contents = template.replace(/^([A-Z][A-Z0-9_]*)=.*$/gm, (_, key) => {
    const value = source[key];
    for (const delimiter of ['', "'", '"', String.fromCharCode(96)]) {
      const line = key + '=' + delimiter + value + delimiter;
      if (parseEnv(line)[key] === value) return line;
    }
    throw new EnvironmentError([key + ' không thể chuyển nguyên giá trị sang .env.']);
  });
  const result = parseEnv(contents);
  if (environmentKeys.some(key => result[key] !== source[key])) {
    throw new EnvironmentError(['Đọc lại .env không khớp cấu hình nguồn.']);
  }
  try {
    writeFileSync(path, contents, {flag: 'wx', mode: 0o600});
  } catch {
    throw new EnvironmentError(['Không thể tạo .env mới. Kiểm tra quyền ghi và tệp hiện có.']);
  }
  console.log('Đã tạo .env và đối chiếu nguyên giá trị của ' + Object.keys(previous).length + ' biến từ cấu hình cũ.');
}

function check() {
  const local = readEnvFile(path);
  checkKeys('.env', local);
  checkKeys('.env.example', readEnvFile(example));
  validateEnvironment(local);
  validateEnvironment(loadEnvironment());
  console.log('Đã xác thực ' + environmentKeys.length + ' biến môi trường. .env và .env.example có cùng danh mục.');
}

function ports() {
  const source = loadEnvironment();
  const {PORT} = validateEnvironment(source, ['PORT']);
  let pgPort = null;
  try {
    const url = new URL(source.DATABASE_URL);
    if (['postgres:', 'postgresql:'].includes(url.protocol)) pgPort = Number(url.port || '5432');
  } catch {
    // Diagnostics can run before database setup.
  }
  console.log(JSON.stringify({web:PORT, postgres:pgPort}));
}

try {
  const mode = process.argv[2];
  if (mode === '--migrate') migrate();
  else if (mode === '--ports') ports();
  else check();
} catch (error) {
  console.error(error instanceof EnvironmentError ? error.message : 'Không thể kiểm tra tệp cấu hình môi trường.');
  process.exitCode = 1;
}
