import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {environmentKeys, fileEnvironment, readEnvFile, root, validateEnvironment} from '../scripts/env.js';

const required = {
  DATABASE_URL: 'postgresql://agv@127.0.0.1:5433/agv',
  JWT_SECRET: 'fixture-jwt-secret-length-at-least-32',
  ADMIN_PASSWORD: 'fixture-admin-password'
};

test('environment template covers project settings and deliberately requires credentials', () => {
  const example = readEnvFile(join(root, '.env.example'));
  assert.deepEqual(Object.keys(example).sort(), [...environmentKeys].sort());
  assert.throws(() => validateEnvironment(example), error =>
    ['DATABASE_URL','JWT_SECRET','ADMIN_PASSWORD'].every(key => error.message.includes(key)));
  validateEnvironment({...example, ...required});
});

test('environment defaults enable Simulation and preserve WebSocket behavior', () => {
  const config = validateEnvironment(required);
  assert.equal(config.HOST, '127.0.0.1');
  assert.equal(validateEnvironment({...required, HOST:'0.0.0.0'}).HOST, '0.0.0.0');
  assert.throws(()=>validateEnvironment({...required, HOST:'8.8.8.8'}),/HOST/);
  assert.equal(config.PLC_MODE, 'simulation');
  assert.equal(config.PLC_WRITE_ENABLED, 'false');
  assert.equal(config.PLC_ALLOWED_ENDPOINTS, '');
  assert.equal(config.DEV_RELOAD, 'auto');
  assert.equal(config.WS_UPDATE_INTERVAL_MS, 350);
  assert.equal(config.WS_AUTH_TIMEOUT_MS, 5000);
  assert.equal(config.WS_MAX_PAYLOAD_BYTES, 8192);
  assert.equal(validateEnvironment({...required, PORT:'0', PLC_MAX_CONNECTIONS:'3'}).PLC_MAX_REQUESTS, 3);
});

test('environment validation reports invalid keys without showing their values', () => {
  const wrong = {
    DATABASE_URL:'not-a-url-fixture',
    JWT_SECRET:'private-jwt',
    ADMIN_PASSWORD:'private',
    HOST:'invalid host',
    PORT:'65536',
    PLC_WRITE_ENABLED:'true',
    PLC_ALLOWED_ENDPOINTS:'invalid-lan-address',
    PLC_MAX_CONNECTIONS:'4',
    PLC_MAX_REQUESTS:'8',
    WS_UPDATE_INTERVAL_MS:'5'
  };
  assert.throws(() => validateEnvironment(wrong), error => {
    for (const key of Object.keys(wrong).filter(key => key !== 'PLC_MAX_CONNECTIONS')) {
      assert.ok(error.message.includes(key));
    }
    for (const value of [wrong.DATABASE_URL, wrong.JWT_SECRET, wrong.ADMIN_PASSWORD, wrong.PLC_ALLOWED_ENDPOINTS]) {
      assert.ok(!error.message.includes(value));
    }
    return true;
  });
});

test('root .env takes precedence and legacy files combine only when root is absent', t => {
  const directory = mkdtempSync(join(tmpdir(), 'agv-env-'));
  t.after(() => rmSync(directory, {recursive:true, force:true}));
  mkdirSync(join(directory, 'server'));
  writeFileSync(join(directory, 'server', '.env'), 'PORT=6100\nJWT_SECRET=fixture-legacy-value\n');
  writeFileSync(join(directory, '.env.local'), 'PORT=6200\n');
  assert.deepEqual(fileEnvironment(directory), {PORT:'6200', JWT_SECRET:'fixture-legacy-value'});
  writeFileSync(join(directory, '.env'), 'PORT=6300\n');
  assert.deepEqual(fileEnvironment(directory), {PORT:'6300'});
});

test('startup refuses example or malformed credentials before starting the database', () => {
  const env = {
    ...process.env,
    ...required,
    DATABASE_URL:'malformed-database-connection-fixture',
    JWT_SECRET:'sensitive',
    ADMIN_PASSWORD:'',
    PLC_WRITE_ENABLED:'true'
  };
  for (const args of [['scripts/run.js','dev'], ['server/index.js']]) {
    const result = spawnSync(process.execPath, args, {cwd:root, env, encoding:'utf8', timeout:10000});
    assert.equal(result.status, 1);
    for (const key of ['DATABASE_URL','JWT_SECRET','ADMIN_PASSWORD','PLC_WRITE_ENABLED']) {
      assert.ok(result.stderr.includes(key));
    }
    for (const value of [env.DATABASE_URL, env.JWT_SECRET, required.ADMIN_PASSWORD]) {
      assert.ok(!result.stderr.includes(value));
    }
    assert.equal(result.stdout, '');
  }
});
