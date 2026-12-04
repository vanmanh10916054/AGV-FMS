import {test} from 'node:test';
import assert from 'node:assert/strict';
import {routeGeometry} from '../web/programming/route-geometry.js';
import {validateRoute} from '../web/programming/validation.js';
import {round} from '../web/cad/model.js';

const p=(x,y)=>({x,y});
const rounded=path=>path.map(({x,y})=>p(round(x)+0,round(y)+0));
const line=(...points)=>({type:'polyline',layer:'AGV_LINE',points});
const make=(...entities)=>({nodes:[],edges:[],cad:{unit:'m',entities}});
const card=(id,x,y,uid)=>({id,factory:'QA',x,y:-y,uid,active:true});
const mapping={selectorDevice:'D20',wordOrder:'low-high',actionType:'UINT16',unused:'preserve',termination:'manual'};

test('RFID inside lines follows an exact right angle and no diagonal',()=>{
  const a=card('a',.5,0,4294967295),b=card('b',2,1,0);
  const lookup=routeGeometry(make(line(p(0,0),p(2,0)),line(p(2,0),p(2,2))),[a,b]);
  const {items}=lookup(a,b);
  assert.equal(items.length,1);
  assert.deepEqual(items[0].points,[p(.5,0),p(2,0),p(2,1)]);
  assert.equal(items[0].length,2.5);
});

test('physical curves and crossing lines are connected',()=>{
  const a=card('a',0,0,1),b=card('b',3,1,2);
  const geometry=make(line(p(0,0),p(2,0)),
    {type:'arc',layer:'AGV_LINE',c:p(2,1),r:1,start:-Math.PI/2,sweep:Math.PI/2});
  const path=routeGeometry(geometry,[a,b])(a,b).items[0];
  assert.ok(path.points.length>10);
  assert.ok(Math.abs(path.length-(2+Math.PI/2))<.001);
  const c=card('c',1,1,3);
  const crossing=routeGeometry(make(line(p(0,0),p(2,0)),line(p(1,-1),p(1,2))),[a,c])(a,c);
  assert.ok(crossing.items[0].points.some(q=>q.x===1&&Math.abs(q.y)<1e-10));
});

test('a direct RFID leg wins over a loop in preview while explicit choices still apply in operation',()=>{
  const a=card('a',.25,0,1),b=card('b',1.75,0,2);
  const geometry=make(line(p(0,0),p(2,0)),line(p(0,0),p(0,1),p(2,1),p(2,0)));
  const route={factory:'QA',group:'route',number:1,selectorValue:1,layoutVersion:1,
    steps:[{rfidId:a.id,uid:a.uid,action:1},{rfidId:b.id,uid:b.uid,action:2}]};
  const check=validateRoute(route,geometry,1,[a,b],mapping);
  assert.equal(check.choices[2].length,2);
  assert.equal(check.paths.length,0);
  assert.equal(check.canSimulate,false);
  const preview=validateRoute(route,geometry,1,[a,b],mapping,{preview:true});
  assert.deepEqual(preview.previewPaths,[[p(.25,0),p(1.75,0)]]);
  assert.deepEqual(preview.previewLegs,[{sequence:2,points:preview.previewPaths[0]}]);
  assert.equal(preview.canSimulate,true);
  assert.equal(preview.geometryVerified,false);
  route.steps[1].pathKey=check.choices[2].find(choice=>choice.length===4.5).id;
  assert.equal(validateRoute(route,geometry,1,[a,b],mapping).canSimulate,true);
  const chosen=validateRoute(route,geometry,1,[a,b],mapping,{preview:true});
  assert.deepEqual(chosen.previewPaths,chosen.paths);
  assert.equal(chosen.previewPaths[0].length,6);
  assert.equal(validateRoute(route,make(),1,[a,b],mapping,{preview:true}).canSimulate,false);
});

test('virtual RFID stations follow multiple intersections and preserve backtracking order',()=>{
  const a=card('a',.4,0,1),b=card('b',5,2.6,2);
  const geometry=make(line(p(0,0),p(3,0)),line(p(2,-1),p(2,2)),line(p(1,1),p(6,1)),line(p(5,.5),p(5,3)));
  const original=structuredClone(geometry);
  const toB=[p(.4,0),p(2,0),p(2,1),p(5,1),p(5,2.6)];
  const route={factory:'QA',group:'back',selectorValue:4,layoutVersion:1,
    steps:[a,b,b,a,b].map(item=>({rfidId:item.id,uid:item.uid,action:1}))};
  const check=validateRoute(route,geometry,1,[a,b],mapping,{preview:true});
  assert.deepEqual(check.previewPaths.map(rounded),[toB,toB.slice().reverse(),toB]);
  assert.deepEqual(check.previewLegs.map(({sequence,points})=>[sequence,points.length]),[[2,5],[3,0],[4,5],[5,5]]);
  assert.equal(check.canSimulate,true);
  assert.deepEqual(geometry,original);
});

test('RFID movement rebuilds virtual stations and previews the new line positions',()=>{
  const a=card('a',.4,0,1),b=card('b',1.7,0,2);
  const geometry=make(line(p(0,0),p(2,0)),line(p(2,0),p(2,2)));
  const route={factory:'QA',group:'back',selectorValue:4,layoutVersion:1,
    steps:[a,b].map(item=>({rfidId:item.id,uid:item.uid,action:1}))};
  const check=cards=>validateRoute(route,geometry,1,cards,mapping,{preview:true}).previewPaths[0];
  assert.deepEqual(check([a,b]),[p(.4,0),p(1.7,0)]);
  assert.deepEqual(check([a,{...b,x:2,y:-1.5}]),[p(.4,0),p(2,0),p(2,1.5)]);
  assert.deepEqual(check([a,b]),[p(.4,0),p(1.7,0)]);
  const moved=validateRoute(route,geometry,2,[a,{...b,x:2,y:-1.5}],mapping,{preview:true});
  assert.equal(moved.canSimulate,true);
  assert.equal(moved.geometryVerified,false);
});

test('virtual stations on navigation edges preserve one-way restrictions and the original edge IDs',()=>{
  const a=card('a',.4,0,1),b=card('b',2,1.5,2);
  const geometry=make();
  geometry.nodes=[{id:'P1',x:0,y:0},{id:'P2',x:2,y:0},{id:'P3',x:2,y:-2}];
  geometry.edges=[{id:'L1',from:'P1',to:'P2',oneWay:true},{id:'L2',from:'P2',to:'P3'}];
  const lookup=routeGeometry(geometry,[a,b]);
  assert.deepEqual(rounded(lookup(a,b).preferred.points),[p(.4,0),p(2,0),p(2,1.5)]);
  assert.deepEqual(lookup(a,b).preferred.edgeIds,['L1','L2']);
  assert.equal(lookup(b,a).preferred,undefined);
});
