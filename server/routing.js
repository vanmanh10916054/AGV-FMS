import {findPath,navigationGraph} from '../web/cad/navigation.js';

export const graph=navigationGraph;

export function route(layout,start,end) {
  const result=findPath(graph(layout),start,end);
  return result&&{path:result.path,cost:result.cost};
}

export function choose(layout,vehicles,target,{reserved=new Set(),preferred,charging=false,speed=75}={}) {
  const network=graph(layout,{speed});
  let best=null;
  for(const vehicle of vehicles) {
    if(!vehicle.online||vehicle.status!=='idle'||(!charging&&vehicle.battery<30)) continue;
    if(preferred&&preferred!==vehicle.id) continue;
    const candidate=findPath(network,vehicle.node,target,{blocked:reserved});
    if(candidate&&(!best||candidate.cost<best.route.cost)) best={vehicle:vehicle.id,route:candidate};
  }
  return best;
}
