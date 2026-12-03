export function createRuntime(db,plc) {
  let live=new Map(),timer,pending,stopped;
  async function cycle() {
    const {rows}=await db.query("SELECT v.factory,v.id,v.name,v.battery,v.sim_node,v.initial_node,v.charge_until, "+
      "l.body->'nodes' AS nodes FROM vehicles v JOIN factories f ON f.code=v.factory "+
      "JOIN layouts l ON l.factory=v.factory LEFT JOIN plc_connections c ON c.factory_id=v.factory AND c.vehicle_id=v.id "+
      "WHERE NOT COALESCE(c.config->>'mode' IN ('read-only','read-write'),false) ORDER BY v.id");
    const next=new Map();
    for(const row of rows) {
      if(!next.has(row.factory)) next.set(row.factory,[]);
      const node=[row.sim_node,row.initial_node,row.nodes?.[0]?.id].find(id=>row.nodes?.some(item=>item.id===id));
      const charging=row.charge_until&&new Date(row.charge_until)>new Date();
      next.get(row.factory).push({id:row.id,name:row.name,factory:row.factory,battery:row.battery,node,online:true,
        status:charging?'charging':'idle',source:'simulation',connectionQuality:'simulation'});
    }
    live=next;
  }
  function schedule() {
    if(stopped)return;
    pending=cycle().catch(error=>console.error('Runtime:',error.code??'INTERNAL')).finally(()=>{
      if(!stopped)timer=setTimeout(schedule,500);
    });
  }
  return {
    snapshot(factory) {
      const real=plc.snapshot(factory);
      const ids=new Set(real.map(vehicle=>vehicle.id));
      return {vehicles:[...(live.get(factory)??[]).filter(vehicle=>!ids.has(vehicle.id)),...real]};
    },
    start:schedule,
    async stop(){stopped=true;clearTimeout(timer);await pending;}
  };
}
