import assert from 'node:assert/strict';
import {test} from 'node:test';
import {drawingKind,drawingMetadata} from './drawings.js';
import {samplePdf,sampleDxf} from './drawing-fixtures.js';
import {readCadDxf} from '../web/cad/dxf.js';
import {freshReference,referenceDxf,referenceTransform,scaleFromPoints} from '../web/cad/reference.js';
import {validateRoute} from '../web/programming/validation.js';

test('drawing format and bounded metadata validation',()=>{
  assert.equal(drawingKind(samplePdf()),'pdf');
  assert.equal(drawingKind(Buffer.from(sampleDxf)),'dxf');
  assert.throws(()=>drawingKind(Buffer.from('%PDF-1.7')),error=>error.status===415);
  assert.throws(()=>drawingKind(Buffer.alloc((12<<20)+1)));
  assert.throws(()=>drawingMetadata({...freshReference(),scale:0}));
  assert.throws(()=>drawingMetadata({...freshReference(),rotation:15}));
  assert.throws(()=>drawingMetadata({...freshReference(),page:501}));
  assert.deepEqual(drawingMetadata(freshReference()),freshReference());
});

test('DXF transforms inserts, approximates specified curves, and reports omissions',()=>{
  const drawing=readCadDxf(sampleDxf);
  assert.equal(drawing.layers.find(layer=>layer.name==='AGV').lineType,'DASHED');
  assert.ok(drawing.entities.some(entity=>entity.type==='arc'));
  assert.ok(drawing.entities.some(entity=>entity.sourceType==='ELLIPSE'&&entity.closed));
  const spline=drawing.entities.find(entity=>entity.sourceType==='SPLINE');
  assert.deepEqual(spline.points[0],{x:0,y:0});
  assert.deepEqual(spline.points.at(-1),{x:100,y:0});
  const block=drawing.entities.find(entity=>entity.type==='line'&&entity.layer==='WALL');
  assert.deepEqual(block.points[0],{x:10,y:10});
  assert.ok(Math.abs(block.points[1].y-34)<1e-8);
  assert.ok(drawing.warnings.some(item=>item.includes('XLINE')));
  assert.ok(drawing.warnings.some(item=>item.includes('HATCH')));
  const ref=referenceDxf(drawing,{...freshReference(),x:100,y:200,rotation:90},'mm');
  assert.deepEqual(ref.entities[0].points,[{x:100,y:200},{x:0,y:300}]);
  assert.ok(ref.layers.every(layer=>layer.locked));
});

test('two-point calibration preserves the world anchor and converts units',()=>{
  const base={...freshReference('mm'),x:50,y:60};
  const a={x:60,y:80},b={x:160,y:80};
  const next=scaleFromPoints(base,'mm',a,b,2,'m');
  assert.equal(next.scale,20);
  const transform=referenceTransform(next,'mm');
  assert.deepEqual(transform.project({x:10,y:20}),a);
  assert.deepEqual(transform.project({x:110,y:20}),{x:2060,y:80});
});

test('twenty-four PDF-only RFID steps retain UINT32 and block unverified geometry',()=>{
  const first={id:'a',factory:'QA',uid:4294967295,x:0,y:15,active:true};
  const second={id:'b',factory:'QA',uid:0,x:50,y:25,active:true};
  const cards=[first,second];
  const steps=Array.from({length:24},(_,i)=>({rfidId:cards[i%2].id,uid:cards[i%2].uid,action:14}));
  const route={factory:'QA',group:'route',number:1,selectorValue:1,layoutVersion:1,steps};
  const mapping={selectorDevice:'D20',wordOrder:'low-high',actionType:'UINT16',unused:'preserve',termination:'manual'};
  const layout={nodes:[],edges:[]};
  const pdf=validateRoute(route,layout,1,cards,mapping,{kind:'pdf'});
  assert.equal(pdf.canPublish,false);
  assert.equal(pdf.steps[0].uid,4294967295);
  assert.equal(pdf.paths.length,0);
  assert.equal(pdf.issues.filter(item=>item.code==='path').length,23);
  assert.equal(pdf.canSimulate,false);
  assert.equal(validateRoute(route,layout,1,cards,mapping,{kind:'dxf'}).canPublish,false);
});
