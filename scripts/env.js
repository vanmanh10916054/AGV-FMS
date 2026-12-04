import {readFileSync} from 'node:fs';
import {isIP} from 'node:net';
import {fileURLToPath} from 'node:url';
import {isAbsolute, join} from 'node:path';
import {parseEnv} from 'node:util';
import {endpointPolicy} from '../server/plc/config.js';
import {loopbackHost,privateEndpoint,writeRanges} from '../server/plc/memory.js';

export const root = fileURLToPath(new URL('../', import.meta.url));
export const server = join(root, 'server');

export function readEnvFile(path) {
  try {
    return parseEnv(readFileSync(path, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw new EnvironmentError(['Không thể đọc ' + path + '. Kiểm tra quyền và định dạng tệp.']);
  }
}

export function fileEnvironment(directory = root) {
  return readEnvFile(join(directory, '.env')) ?? {
    ...readEnvFile(join(directory, 'server', '.env')),
    ...readEnvFile(join(directory, '.env.local'))
  };
}

export function loadEnvironment() {
  return {...fileEnvironment(), ...process.env};
}

export class EnvironmentError extends Error {
  constructor(issues) {
    super('Cấu hình môi trường không hợp lệ. Kiểm tra .env ở thư mục gốc hoặc biến của tiến trình:\n- ' + issues.join('\n- '));
    this.name = 'EnvironmentError';
  }
}

function choice(fallback, ...allowed) {
  return {fallback, expected: allowed.join(' | '), valid: value => allowed.includes(value)};
}

function integer(fallback, min, max) {
  return {fallback, expected: 'số nguyên từ ' + min + ' đến ' + max,
    valid: value => /^\d+$/.test(value) && Number(value) >= min && Number(value) <= max, convert: Number};
}

function secret(min, placeholder) {
  return {expected: 'chuỗi riêng dài ít nhất ' + min + ' ký tự, thay giá trị mẫu',
    valid: value => value.length >= min && value.trim().length > 0 && value !== placeholder && !value.includes('\0')};
}

function databaseUrl(optional = false) {
  return {
    ...(optional && {fallback: ''}),
    expected: 'URL postgres:// hoặc postgresql:// có máy chủ, tên database và thông tin kết nối thực',
    valid(value) {
      if (optional && value === '') return true;
      try {
        const url = new URL(value);
        if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname ||
            !url.pathname.slice(1) || url.port === '0' || url.hash || /\s/.test(value)) return false;
        const pieces = [url.username, url.password, url.pathname.slice(1)].map(decodeURIComponent);
        return pieces.every(piece => !piece.includes('\0')) &&
          !pieces.slice(0, 2).some(piece => /^(?:CHANGE_ME|REPLACE_ME)$/i.test(piece));
      } catch {
        return false;
      }
    }
  };
}

const definitions = {
  NODE_ENV: choice('development', 'development', 'test', 'production'),
  HOST: {fallback: '127.0.0.1', expected: 'địa chỉ IPv4, IPv6 hoặc tên máy chủ hợp lệ',
    valid: value => Boolean(isIP(value) || (value.length <= 253 &&
      /^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)*[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.?$/i.test(value)))},
  PORT: integer('3000', 0, 65535),
  DATABASE_URL: databaseUrl(),
  DATABASE_ADMIN_URL: databaseUrl(true),
  PG_BIN: {fallback: '', expected: 'đường dẫn tuyệt đối tới thư mục bin của PostgreSQL hoặc để trống',
    valid: value => value === '' || (isAbsolute(value) && !value.includes('\0'))},
  JWT_SECRET: secret(32, 'replace-with-at-least-32-random-characters'),
  ADMIN_PASSWORD: secret(12, 'replace-with-strong-password'),
  PLC_DEVELOPMENT_MODE: {...choice('false','false','true'),optionalFile:true},
  PLC_DEV_WRITE_RANGES: {fallback:'',optionalFile:true,expected:'danh sách vùng D/R/M như D200-D220,R100,M50',
    valid: value => {writeRanges(value);return true;}},
  PLC_MODE: choice('simulation', 'simulation', 'read-only'),
  PLC_ALLOWED_ENDPOINTS: {fallback: '', expected: 'danh sách IP/CIDR:cổng hợp lệ, phân cách bằng dấu phẩy',
    valid: value => {endpointPolicy(value); return true;}},
  PLC_MAX_CONNECTIONS: integer('32', 1, 256),
  PLC_ENROLLMENT_NETWORKS: {fallback: '', optionalFile: true,
    expected: 'danh sách chính xác IP hoặc CIDR và cổng được phê duyệt, phân cách bằng dấu phẩy',
    valid: value => {endpointPolicy(value); return true;}},
  PLC_MAX_REQUESTS: {...integer(undefined, 1, 256),
    defaultFrom: source => String(Math.min(8, Number(source.PLC_MAX_CONNECTIONS ?? 32)))},
  PLC_HISTORY_INTERVAL_MS: integer('15000', 1000, 3600000),
  PLC_HISTORY_RETENTION_DAYS: integer('30', 1, 3650),
  WS_UPDATE_INTERVAL_MS: integer('350', 50, 60000),
  WS_AUTH_TIMEOUT_MS: integer('5000', 100, 60000),
  WS_MAX_PAYLOAD_BYTES: integer('8192', 1024, 1048576),
  WS_MAX_BUFFERED_BYTES: integer('1048576', 1024, 16777216),
  LOG_LEVEL: choice('info', 'error', 'info'),
  DEV_RELOAD: choice('auto', 'auto', '0', '1'),
  RUN_INTEGRATION: choice('0', '0', '1'),
  MOCK_PLC_PORT: integer('15000', 0, 65535),
  PLC_WRITE_ENABLED: choice('false', 'false')
};

const groups = {
  app: Object.keys(definitions).filter(key => !['RUN_INTEGRATION', 'MOCK_PLC_PORT'].includes(key)),
  database: ['DATABASE_URL', 'PG_BIN'],
  test: ['RUN_INTEGRATION'],
  mock: ['MOCK_PLC_PORT']
};

export const environmentKeys = Object.freeze(Object.keys(definitions));
export const optionalFileKeys = Object.freeze(environmentKeys.filter(key=>definitions[key].optionalFile));

export function validateEnvironment(source, keys = environmentKeys) {
  const config = {};
  const issues = [];
  for (const key of keys) {
    const {fallback, defaultFrom, expected, valid, convert} = definitions[key];
    const value = source[key] ?? fallback ?? defaultFrom?.(source);
    if (value === undefined || (value === '' && fallback !== '')) {
      issues.push(key + ' bắt buộc hoặc cần một giá trị. Yêu cầu: ' + expected + '.');
      continue;
    }
    try {
      if (!valid(value)) throw new Error();
      config[key] = convert ? convert(value) : value;
    } catch {
      issues.push(key + ' phải là ' + expected + '.');
    }
  }
  if (config.PLC_MAX_REQUESTS > config.PLC_MAX_CONNECTIONS) {
    issues.push('PLC_MAX_REQUESTS phải nhỏ hơn hoặc bằng PLC_MAX_CONNECTIONS.');
  }
  if (config.HOST!==undefined&&config.HOST!=='0.0.0.0'&&!loopbackHost(config.HOST)&&!privateEndpoint(config.HOST,1)) {
    issues.push('HOST phải là loopback, địa chỉ IPv4 riêng của máy chủ hoặc 0.0.0.0 cho truy cập LAN.');
  }
  if (issues.length) throw new EnvironmentError(issues);
  return config;
}

export function environment(group, additional = [], source = loadEnvironment()) {
  return validateEnvironment(source, [...groups[group], ...additional]);
}
