import express from 'express';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import {can, defaultLayout, factoryLock, getLayout, identity, roleNames, transaction} from './store.js';
import {factoryCode, HttpError, identifier, integer, plcConfig, requireInput} from './validate.js';
import {registerCadApi,seedCadVersion,updateLegacyLayout} from './cad-store.js';
import {publishedDrawing,registerDrawings} from './drawings.js';
import {registerPlcApi} from './plc/api.js';
import {writeLegacyPlc} from './plc/store.js';
import {requireEndpoint} from './plc/config.js';
import {registerJournalApi} from './plc/journal-api.js';
import {registerRfidApi} from './programming/rfid-api.js';
import {seedFactoryProgramming} from './programming/store.js';
import {seedRoutes} from './programming/routes-store.js';
import {registerRoutesApi} from './programming/routes-api.js';
import {registerActivity} from './programming/activity.js';

const handle = action => (req, res, next) => Promise.resolve(action(req, res, next)).catch(next);
const reject = (status, detail) => { throw new HttpError(status, detail); };
const forbidden = () => reject(403, 'Bạn không có quyền thực hiện thao tác này tại nhà máy.');
const textField = (value, max = 100) => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= max;
const passwordValid = value => typeof value === 'string' && value.length >= 12 && Buffer.byteLength(value) <= 72;
const allowedRoles = roles => Array.isArray(roles) && roles.every(role => roleNames.includes(role));

export function authentication(db, secret) {
  return async token => {
    if (typeof token !== 'string' || token.length > 4096) return;
    const payload = jwt.verify(token, secret, {algorithms: ['HS256']});
    if (typeof payload.sub === 'string') return identity(db, payload.sub);
  };
}

export function createApi(db, runtime, secret, authenticate,plcService,mock) {
  const api = express.Router();
  const scope = (role, action) => handle(async (req, res) => {
    const factory = req.params.f;
    if (!can(req.user, factory, role)) forbidden();
    await action(req, res, factory);
  });
  const systemOnly = (req, res, next) => req.user.systemAdmin ? next() : forbidden();
  const attempts = new Map();

  api.post('/login', handle(async (req, res) => {
    const now = Date.now();
    for (const [key, entry] of attempts) if (entry.ends <= now) attempts.delete(key);
    const key = req.ip;
    const entry = attempts.get(key) ?? {count: 0, ends: now + 60000};
    if (entry.count >= 20) reject(429, 'Thử đăng nhập lại sau một phút.');
    entry.count++;
    attempts.set(key, entry);
    const {username, password} = req.body ?? {};
    if (!textField(username, 100) || typeof password !== 'string' || password.length > 200) reject(401, 'Sai tài khoản hoặc mật khẩu.');
    const {rows: [user]} = await db.query('SELECT hash FROM users WHERE username=$1', [username]);
    if (!user || !await bcrypt.compare(password, user.hash)) reject(401, 'Sai tài khoản hoặc mật khẩu.');
    attempts.delete(key);
    res.json({token: jwt.sign({sub: username}, secret, {algorithm: 'HS256', expiresIn: '8h'})});
  }));

  api.use(handle(async (req, res, next) => {
    try {
      const bearer = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '');
      req.user = await authenticate(bearer?.[1]);
    } catch (error) {
      if (!(error instanceof jwt.JsonWebTokenError)) throw error;
    }
    if (!req.user) reject(401, 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn.');
    res.set('Cache-Control', 'no-store');
    next();
  }));

  api.get('/me', (req, res) => res.json(req.user));
  api.get('/factories', handle(async (req, res) => {
    const {rows} = await db.query('SELECT code,name,mode FROM factories WHERE code=ANY($1) ORDER BY code', [req.user.factories]);
    res.json(rows);
  }));
  api.post('/factories', systemOnly, handle(async (req, res) => {
    const {code, name} = req.body ?? {};
    requireInput(factoryCode(code) && textField(name), 'Mã nhà máy gồm 1–16 ký tự viết hoa, số, dấu gạch ngang hoặc gạch dưới.');
    await transaction(db, async client => {
      await client.query('INSERT INTO factories(code,name) VALUES($1,$2)', [code, name.trim()]);
      await client.query('INSERT INTO layouts(factory,body) VALUES($1,$2)', [code, defaultLayout]);
      await seedCadVersion(client,code,defaultLayout,req.user.username);
      await seedFactoryProgramming(client,code);
      await seedRoutes(client,code);
    });
    res.sendStatus(201);
  }));

  api.get('/users', systemOnly, handle(async (req, res) => {
    const {rows} = await db.query(`
      SELECT u.username,u.system_admin AS "systemAdmin",COALESCE(
        (SELECT jsonb_object_agg(factory,roles) FROM factory_access WHERE username=u.username),'{}') AS access
      FROM users u ORDER BY username
    `);
    res.json(rows);
  }));
  api.post('/users', systemOnly, handle(async (req, res) => {
    const {username, password, role, factories, access: supplied} = req.body ?? {};
    requireInput(identifier(username) && passwordValid(password), 'Tên tài khoản không có khoảng trắng. Mật khẩu dài ít nhất 12 ký tự và tối đa 72 byte.');
    const legacy = supplied === undefined && roleNames.includes(role) && role !== 'admin' && Array.isArray(factories)
      && factories.every(factoryCode);
    const access = legacy ? Object.fromEntries(factories.map(factory => [factory, role === 'engineer' ? ['engineer','operator'] : [role]])) : supplied;
    requireInput(access && typeof access === 'object' && !Array.isArray(access), 'Chọn quyền theo nhà máy.');
    const entries = Object.entries(access);
    requireInput(entries.length && entries.every(([factory, roles]) =>
      req.user.factories.includes(factory) && allowedRoles(roles) && roles.length), 'Quyền hoặc nhà máy không hợp lệ.');
    await transaction(db, async client => {
      await client.query('INSERT INTO users(username,hash,role,factories) VALUES($1,$2,$3,$4)',
        [username, await bcrypt.hash(password, 12), legacy ? role : 'viewer', Object.keys(access)]);
      for (const [factory, roles] of entries) await client.query('INSERT INTO factory_access VALUES($1,$2,$3)',
        [username, factory, [...new Set(roles)]]);
    });
    res.sendStatus(201);
  }));

  api.get('/f/:f/users', scope('admin', async (req, res, factory) => {
    const {rows} = await db.query(`SELECT a.username,a.roles,u.system_admin AS "systemAdmin"
      FROM factory_access a JOIN users u ON u.username=a.username WHERE a.factory=$1 ORDER BY a.username`, [factory]);
    res.json(rows);
  }));
  api.post('/f/:f/users', scope('admin', async (req, res, factory) => {
    const {username, password, roles} = req.body ?? {};
    requireInput(identifier(username) && passwordValid(password) && allowedRoles(roles) && roles.length,
      'Nhập tên tài khoản, mật khẩu từ 12 ký tự và ít nhất một quyền.');
    if (!req.user.systemAdmin && roles.includes('admin')) forbidden();
    await transaction(db, async client => {
      await client.query("INSERT INTO users(username,hash,role,factories) VALUES($1,$2,'viewer',$3)",
        [username, await bcrypt.hash(password, 12), [factory]]);
      await client.query('INSERT INTO factory_access VALUES($1,$2,$3)', [username, factory, [...new Set(roles)]]);
    });
    res.sendStatus(201);
  }));
  api.put('/f/:f/users/:username', scope('admin', async (req, res, factory) => {
    const {roles} = req.body ?? {};
    requireInput(allowedRoles(roles), 'Danh sách quyền không hợp lệ.');
    await transaction(db, async client => {
      const {rows: [target]} = await client.query('SELECT system_admin FROM users WHERE username=$1 FOR UPDATE', [req.params.username]);
      if (!target) reject(404, 'Không tìm thấy tài khoản.');
      if (target.system_admin) forbidden();
      const {rows: [existing]} = await client.query('SELECT roles FROM factory_access WHERE username=$1 AND factory=$2', [req.params.username, factory]);
      if (!req.user.systemAdmin && (!existing || existing.roles.includes('admin') || roles.includes('admin'))) forbidden();
      if (roles.length) await client.query(`INSERT INTO factory_access VALUES($1,$2,$3)
        ON CONFLICT(username,factory) DO UPDATE SET roles=EXCLUDED.roles`, [req.params.username, factory, [...new Set(roles)]]);
      else await client.query('DELETE FROM factory_access WHERE username=$1 AND factory=$2', [req.params.username, factory]);
    });
    res.sendStatus(204);
  }));

  api.get('/f/:f/state', scope('viewer', async (req, res, factory) => {
    const summary = req.query.summary === '1';
    const {rows: [data]} = await db.query(`
      SELECT f.mode,f.speed,l.revision,CASE WHEN $2 THEN NULL ELSE l.body END AS layout,
      (SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY t.id::bigint DESC),'[]') FROM
        (SELECT id::text,factory,target,status,assignment-'motion' AS assignment,created,kind,vehicle
        FROM tasks WHERE factory=$1 ORDER BY tasks.id DESC LIMIT 100) t) AS tasks
      FROM factories f JOIN layouts l ON l.factory=f.code WHERE f.code=$1
    `, [factory, summary]);
    const drawing=await publishedDrawing(db,factory);
    res.json({...data, drawing, ...runtime.snapshot(factory, data.mode)});
  }));

  registerCadApi(api,scope,db);
  registerDrawings(api,scope,db);
  registerRfidApi(api,scope,db);
  registerRoutesApi(api,scope,db,plcService,mock);
  registerActivity(api,scope,db,runtime);
  registerPlcApi(api,scope,db,plcService);
  registerJournalApi(api,scope,db,plcService);
  api.put('/f/:f/layout', scope('engineer', async (req, res, factory) => {
    const revision = await updateLegacyLayout(db,factory,req.body,req.get('If-Match'),req.user.username);
    res.set('ETag', '"' + revision + '"').sendStatus(204);
  }));

  api.post('/f/:f/tasks', scope('operator', async (req, res, factory) => {
    const {target, kind = 'transport', vehicle = null} = req.body ?? {};
    requireInput(['transport','charge'].includes(kind) && (vehicle === null || identifier(vehicle)));
    await transaction(db, async client => {
      const settings = await factoryLock(client, factory);
      if (settings.mode !== 'simulation') reject(409, 'Tạo nhiệm vụ chỉ khả dụng trong chế độ mô phỏng.');
      const {body} = await getLayout(client, factory);
      const point = body.nodes.find(node => node.id === target);
      requireInput(point && (kind !== 'charge' || point.type === 'charger'), 'Đích nhiệm vụ không hợp lệ.');
      if (vehicle) requireInput((await client.query(`SELECT 1 FROM vehicles v LEFT JOIN plc_connections c ON
        c.factory_id=v.factory AND c.vehicle_id=v.id WHERE v.factory=$1 AND v.id=$2 AND
        NOT COALESCE(c.config @> '{"mode":"read-only","standalone":true}',false)`, [factory, vehicle])).rowCount,
        'AGV không thuộc nhà máy này hoặc đang ở chế độ PLC chỉ đọc.');
      await client.query('INSERT INTO tasks(factory,target,kind,vehicle) VALUES($1,$2,$3,$4)', [factory, target, kind, vehicle]);
    });
    res.sendStatus(201);
  }));
  api.post('/f/:f/tasks/:id/cancel', scope('operator', async (req, res, factory) => {
    requireInput(/^\d{1,18}$/.test(req.params.id));
    await transaction(db, async client => {
      await factoryLock(client, factory);
      const result = await client.query("UPDATE tasks SET status='cancelled' WHERE factory=$1 AND id=$2 AND status='queued'",
        [factory, req.params.id]);
      if (!result.rowCount) reject(409, 'Chỉ hủy được nhiệm vụ đang chờ.');
    });
    res.sendStatus(204);
  }));

  api.get('/f/:f/faults', scope('viewer', async (req, res, factory) => {
    res.json((await db.query('SELECT * FROM fault_log WHERE factory=$1 ORDER BY id DESC LIMIT 200', [factory])).rows);
  }));
  api.post('/f/:f/faults/:id/ack', scope('operator', async (req, res, factory) => {
    requireInput(/^\d{1,18}$/.test(req.params.id));
    const result = await db.query(`UPDATE fault_log SET acknowledged=COALESCE(acknowledged,now()),
      acknowledged_by=COALESCE(acknowledged_by,$3) WHERE factory=$1 AND id=$2`, [factory, req.params.id, req.user.username]);
    if (!result.rowCount) reject(404, 'Không tìm thấy lỗi.');
    res.sendStatus(204);
  }));

  api.get('/f/:f/vehicles', scope('admin', async (req, res, factory) => {
    const {rows} = await db.query('SELECT id,name,initial_node,plc FROM vehicles WHERE factory=$1 ORDER BY id', [factory]);
    res.json(rows.map(row => ({...row, approved: Boolean(row.plc&&plcService.allows(row.plc.host,row.plc.port))})));
  }));
  api.post('/f/:f/vehicles', scope('admin', async (req, res, factory) => {
    const {id, name, node, battery = 80, plc = null} = req.body ?? {};
    requireInput(identifier(id) && textField(name) && integer(battery, 0, 100), 'Kiểm tra mã xe, tên và mức pin.');
    const config = plc === null ? null : plcConfig(plc);
    if(config) requireEndpoint(plcService.allows,config);
    await transaction(db, async client => {
      await factoryLock(client, factory);
      const {body} = await getLayout(client, factory);
      requireInput(!node || body.nodes.some(point => point.id === node), 'Điểm xuất phát không hợp lệ.');
      await client.query('INSERT INTO vehicles(factory,id,name,initial_node,battery,plc) VALUES($1,$2,$3,$4,$5,$6)',
        [factory, id, name.trim(), node || null, battery, config]);
      if(config) await writeLegacyPlc(client,factory,id,config);
    });
    plcService.changed?.(factory,id);
    res.sendStatus(201);
  }));
  api.put('/f/:f/vehicles/:id/plc', scope('plc_config', async (req, res, factory) => {
    const config = plcConfig(req.body);
    requireEndpoint(plcService.allows,config);
    await transaction(db, async client => {
      await factoryLock(client, factory);
      const result = await client.query('UPDATE vehicles SET plc=$3 WHERE factory=$1 AND id=$2', [factory, req.params.id, config]);
      if (!result.rowCount) reject(404, 'Không tìm thấy AGV.');
      const exists=await client.query('SELECT 1 FROM plc_connections WHERE factory_id=$1 AND vehicle_id=$2',[factory,req.params.id]);
      if(exists.rowCount) reject(409,'Hãy chỉnh kết nối hiện có trong PLC Connection Manager.');
      await writeLegacyPlc(client,factory,req.params.id,config);
      await client.query('UPDATE fault_log SET cleared=now() WHERE factory=$1 AND vehicle=$2 AND cleared IS NULL',
        [factory, req.params.id]);
    });
    plcService.changed?.(factory,req.params.id);
    res.sendStatus(204);
  }));

  api.put('/f/:f/settings', scope('admin', async (req, res, factory) => {
    const {name, mode, speed} = req.body ?? {};
    requireInput(textField(name) && ['simulation','read-only'].includes(mode) && integer(speed, 20, 250),
      'Kiểm tra tên, chế độ và tốc độ (20–250).');
    await transaction(db, async client => {
      const current = await factoryLock(client, factory);
      if (mode !== current.mode) {
        const pending = await client.query("SELECT 1 FROM tasks WHERE factory=$1 AND status='simulated_assigned' LIMIT 1", [factory]);
        if (pending.rowCount) reject(409, 'Chờ các xe hoàn thành nhiệm vụ trước khi đổi chế độ.');
        if (mode === 'read-only') {
          if(!plcService.readEnabled) reject(409,'Máy chủ đang đặt PLC_MODE=simulation.');
          const {rows} = await client.query('SELECT config FROM plc_connections WHERE factory_id=$1', [factory]);
          if (!rows.some(({config}) => config.enabled && config.mode==='read-only' && plcService.allows(config.host,config.port))) {
            reject(409, 'Cần ít nhất một kết nối PLC chỉ đọc được bật và có IP/cổng được phép.');
          }
        } else await client.query('UPDATE fault_log SET cleared=now() WHERE factory=$1 AND cleared IS NULL', [factory]);
      }
      await client.query('UPDATE factories SET name=$2,mode=$3,speed=$4 WHERE code=$1', [factory, name.trim(), mode, speed]);
    });
    plcService.changed?.(factory);
    res.sendStatus(204);
  }));

  api.use((req, res) => res.status(404).json({error: 'Không tìm thấy API.'}));
  return api;
}
