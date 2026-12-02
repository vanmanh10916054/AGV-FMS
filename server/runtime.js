import {choose} from './routing.js';
import {motionPosition} from '../web/geometry.js';
import {factoryLock, getNavigation, transaction} from './store.js';

const CHARGE_MS = 15000;
const empty = {vehicles: [], traffic: {reserved: [], waiting: null}};
export function createRuntime(db,plc) {
  const live = new Map();
  let timer;
  let pending;
  let stopped = false;

  async function simulate(factory) {
    const result = await transaction(db, async client => {
      const settings = await factoryLock(client, factory);
      if (settings.mode !== 'simulation') return;
      const {nodes,edges,unit} = await getNavigation(client,factory);
      const layout = {nodes,edges,cad:{unit}};
      const now = Date.now();
      await client.query(`UPDATE vehicles SET battery=100,charge_until=NULL
        WHERE factory=$1 AND charge_until <= $2`, [factory, new Date(now)]);
      const {rows: active} = await client.query(
        "SELECT * FROM tasks WHERE factory=$1 AND status='simulated_assigned' ORDER BY id", [factory]);
      const moving = new Map();
      const reserved = new Set();
      for (const task of active) {
        const {motion, vehicle} = task.assignment ?? {};
        if (!motion?.start || !vehicle) {
          await client.query("UPDATE tasks SET status='queued' WHERE id=$1", [task.id]);
        } else if (now >= motion.start + motion.duration) {
          const until = task.kind === 'charge' ? new Date(motion.start + motion.duration + CHARGE_MS) : null;
          await client.query(`UPDATE vehicles SET sim_node=$3, charge_until=$4,
            battery=GREATEST(0,battery-$5) WHERE factory=$1 AND id=$2`,
          [factory, vehicle, task.target, until, (motion.distance ?? motion.cost) > 0 ? 3 : 0]);
          await client.query("UPDATE tasks SET status='simulated_done' WHERE id=$1", [task.id]);
        } else {
          moving.set(vehicle, motion);
          for (const node of task.assignment.route.path) reserved.add(node);
        }
      }
      const {rows} = await client.query(`SELECT v.* FROM vehicles v LEFT JOIN plc_connections c
        ON c.factory_id=v.factory AND c.vehicle_id=v.id WHERE v.factory=$1
        AND NOT COALESCE(c.config @> '{"mode":"read-only","standalone":true}',false) ORDER BY v.id`, [factory]);
      const points = new Set(layout.nodes.map(node => node.id));
      const vehicles = rows.map(row => {
        const motion = moving.get(row.id);
        const node = [row.sim_node, row.initial_node, layout.nodes[0]?.id].find(id => points.has(id));
        return {id: row.id, name: row.name, factory, battery: row.battery, online: true, node,source:'simulation',connectionQuality:'simulation',
          status: motion ? 'busy' : row.charge_until ? 'charging' : 'idle',
          ...(motion && {motion, sampledAt: now, position: motionPosition(motion, now - motion.start)}),
          ...(row.charge_until && {chargeUntil: row.charge_until})};
      });
      const {rows: [task]} = await client.query(
        "SELECT * FROM tasks WHERE factory=$1 AND status='queued' ORDER BY id LIMIT 1", [factory]);
      let waiting = null;
      if (task) {
        const charging = task.kind === 'charge';
        const occupied = vehicles.filter(vehicle => vehicle.status === 'charging').map(vehicle => vehicle.node);
        const blocked = new Set([...reserved, ...occupied]);
        const unavailable = occupied.includes(task.target);
        const assignment = choose(layout, vehicles, task.target, {reserved:blocked, preferred:task.vehicle, charging, speed:settings.speed});
        if (assignment) {
          const {path, cost, segments, length, travelTime} = assignment.route;
          const end = layout.nodes.find(node => node.id === task.target);
          const motion = {start: now, duration: Math.max(650, Math.ceil(travelTime)), cost, distance:length, travelTime, end, segments};
          await client.query("UPDATE tasks SET status='simulated_assigned',assignment=$2 WHERE id=$1",
            [task.id, {vehicle: assignment.vehicle, route: {path, cost, length}, motion}]);
          const vehicle = vehicles.find(item => item.id === assignment.vehicle);
          Object.assign(vehicle, {status: 'busy', motion, sampledAt: now, position: motionPosition(motion, 0)});
          for (const node of path) reserved.add(node);
        } else {
          waiting = {id: task.id, target: task.target, reason: unavailable ? 'charger' : blocked.size ? 'traffic' : 'route'};
        }
      }
      return {vehicles, mode: 'simulation', traffic: {reserved: [...reserved], waiting}};
    });
    if (result) live.set(factory, result);
  }

  async function cycle() {
    const {rows} = await db.query("SELECT code FROM factories WHERE mode='simulation'");
    const results = await Promise.allSettled(rows.map(row=>simulate(row.code)));
    for (const result of results) if (result.status === 'rejected') console.error('Runtime:', result.reason.code??'INTERNAL');
  }

  function schedule() {
    if (stopped) return;
    pending = cycle().catch(error => console.error('Runtime:', error.code??'INTERNAL')).finally(() => {
      if (!stopped) timer = setTimeout(schedule, 500);
    });
  }

  return {

    snapshot: (factory, mode) => {
      if(mode==='read-only') return {...empty,vehicles:plc.snapshot(factory)};
      const snapshot = live.get(factory);
      const selected = snapshot && (!mode || snapshot.mode === mode) ? snapshot : empty;
      const real=plc.snapshot(factory).filter(vehicle=>vehicle.standalone);
      if(!real.length) return selected;
      const ids=new Set(real.map(vehicle=>vehicle.id));
      return {...selected,vehicles:[...selected.vehicles.filter(vehicle=>!ids.has(vehicle.id)),...real]};
    },
    start: schedule,
    stop: async () => {
      stopped = true;
      clearTimeout(timer);
      await pending;
    }
  };
}
