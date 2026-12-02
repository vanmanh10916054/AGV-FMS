import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readDxf} from '../web/import-layout.js';
import {motionPosition} from '../web/geometry.js';
import {choose} from './routing.js';
import {validLayout} from './validate.js';

test('curve length and simulation position follow the control point', () => {
  const nodes = [{id:'A',x:0,y:0},{id:'B',x:100,y:0}];
  const edges = [{from:'A',to:'B',control:{x:50,y:100}}];
  const vehicles = [{id:'AGV',online:true,status:'idle',battery:90,node:'A'}];
  const {route} = choose({nodes,edges},vehicles,'B');
  const motion = {...route,end:nodes[1],duration:1000};
  assert.ok(route.cost > 100);
  assert.deepEqual(motionPosition(motion,500),{x:50,y:50});
  assert.deepEqual(motionPosition(motion,1100),{x:100,y:0});
  assert.equal(choose({nodes,edges},vehicles,'B',{reserved:new Set(['B'])}),null);
});

test('DXF 2D import uses ENTITIES, flips Y and preserves polyline curvature', () => {
  const source = [
    '0','SECTION','2','ENTITIES','0','LINE','10','0','20','0','11','100','21','100',
    '0','LWPOLYLINE','70','0','10','0','20','0','42','0.5','10','100','20','0','0','ENDSEC','0','EOF'
  ].join('\n');
  const background = readDxf(source,{x:0,y:0,width:100,height:100});
  assert.equal(background.paths.length,2);
  assert.equal(background.paths[0],'M10.0 80.0L90.0 0.0');
  assert.ok(background.paths[1].split('L').length > 4);
  assert.equal(validLayout({nodes:[],edges:[],background}),true);
  assert.throws(() => readDxf('0\nEOF',{x:0,y:0,width:100,height:100}));
});

test('layout validation preserves V0.1 and rejects duplicate RFID or active SVG', () => {
  const nodes = [{id:'P1',x:0,y:0},{id:'P2',x:10,y:10}];
  const edges = [{from:'P1',to:'P2'}];
  assert.equal(validLayout({nodes,edges}),true);
  assert.equal(validLayout({nodes:nodes.map(node => ({...node,rfid:1})),edges}),false);
  assert.equal(validLayout({nodes,edges,background:{type:'image',x:0,y:0,width:1,height:1,data:'data:image/svg+xml;base64,AAAA'}}),false);
});
