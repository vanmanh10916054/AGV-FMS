import {test} from 'node:test';
import assert from 'node:assert/strict';
import {routeGeometry} from '../web/programming/route-geometry.js';
import {validateRoute} from '../web/programming/validation.js';

const p=(x,y)=>({x,y});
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

test('ambiguous paths require a stored choice and unconnected RFID cannot run',()=>{
  const a=card('a',0,0,1),b=card('b',2,0,2);
  const geometry=make(line(p(0,0),p(2,0)),line(p(0,0),p(0,1),p(2,1),p(2,0)));
  const route={factory:'QA',group:'route',number:1,selectorValue:1,layoutVersion:1,
    steps:[{rfidId:a.id,uid:a.uid,action:1},{rfidId:b.id,uid:b.uid,action:2}]};
  const check=validateRoute(route,geometry,1,[a,b],mapping);
  assert.equal(check.choices[2].length,2);
  assert.equal(check.paths.length,0);
  assert.equal(check.canSimulate,false);
  route.steps[1].pathKey=check.choices[2].find(choice=>choice.length===4).id;
  assert.equal(validateRoute(route,geometry,1,[a,b],mapping).canSimulate,true);
  assert.equal(validateRoute(route,make(),1,[a,b],mapping).canPublish,false);
});
