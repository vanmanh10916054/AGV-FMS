import {test} from 'node:test';
import assert from 'node:assert/strict';
import {actions,groups,parseUID,parseCsv,encodeCsv} from '../web/programming/model.js';
import {splitWords,joinWords,generatePlcPreview,stepAddress,encodeActionArray,safeMemoryAddress,
  decodeActionArray,decodeRfidArray,gxPreview} from '../web/programming/encoder.js';
import {createMockRouteTransfer} from './programming/mock-transfer.js';
import {projectRoute} from './programming/monitor.js';
import {validateRoute} from '../web/programming/validation.js';

const mapping={selectorDevice:'D20',wordOrder:'high-low',actionType:'UINT16',unused:'preserve',termination:'PLC test fixture'};
const step=(uid,action=1)=>({uid,action});
test('UINT32 retains all required boundary values in both word orders',()=>{
  for(const uid of [0,1,65535,65536,2147483647,2147483648,4294967295]) {
    assert.equal(parseUID(String(uid)),uid);
    for(const order of ['low-high','high-low']) assert.equal(joinWords(splitWords(uid,order),order),uid);
  }
  assert.equal(parseUID('0xFFFFFFFF'),4294967295);
  assert.ok(Number.isNaN(parseUID('-1')));
  assert.deepEqual(splitWords(2147483648,'high-low'),[32768,0]);
  assert.throws(()=>splitWords(4294967296,'low-high'));
});

test('catalog, map, encode, decode, preview and protected registers',()=>{
  assert.deepEqual(Object.values(groups).map(group=>group.count),[60,3,6,3,6]);
  assert.equal(actions[2].name,'Trái 10s GT');
  assert.equal(actions[3].name,'Trái 10s TT');
  assert.deepEqual(stepAddress(0),{rfid:1002,action:1052});
  assert.deepEqual(stepAddress(23),{rfid:1048,action:1098});
  assert.throws(()=>stepAddress(24));
  const payload=Array.from({length:24},(_,i)=>step(i===23?4294967295:3100567801,(i%14)+1));
  const encoded=generatePlcPreview(payload,mapping);
  assert.equal(encoded.length,24);
  assert.deepEqual(decodeRfidArray(encoded.map(row=>row.rfidWords),mapping.wordOrder),payload.map(row=>row.uid));
  assert.equal(encoded.at(-1).low,65535);
  assert.equal(encoded.at(-1).high,65535);
  assert.equal(encoded.at(-1).actionAddress,'D1098');
  assert.ok(!encoded.some(row=>row.cells.some(cell=>cell.address===1050||cell.address===1051)));
  assert.equal(generatePlcPreview([step(0)],mapping)[1].cells.length,0);
  assert.equal(safeMemoryAddress(1053,mapping),false);
  assert.equal(safeMemoryAddress(20,mapping),false);
  assert.equal(safeMemoryAddress(1053,{...mapping,actionType:'UINT32'}),true);
  const u32={...mapping,actionType:'UINT32'};
  assert.deepEqual(decodeActionArray(encodeActionArray(payload,u32),'UINT32','high-low'),payload.map(item=>item.action));
  assert.match(gxPreview(encoded),/DMOV HFFFFFFFF D1048/);
  assert.throws(()=>generatePlcPreview([...payload,step(0)],mapping));
  assert.throws(()=>generatePlcPreview([step(0,15)],mapping));
  assert.deepEqual(parseCsv(encodeCsv(['name','note'],[{name:'Thẻ "1"',note:'=1+2'}])),[{name:'Thẻ "1"',note:'=1+2'}]);
});

test('route validation uses directed graph travel through intermediate nodes and allows a repeated UID',()=>{
  const factory='NM1';
  const nodes=[{id:'A',x:0,y:0,rfid:0},{id:'B',x:10,y:0},{id:'C',x:20,y:0,rfid:4294967295}];
  const cards=[{id:'I1',nodeId:'A',uid:0,active:true,factory},{id:'I2',nodeId:'C',uid:4294967295,active:true,factory}];
  const layout={nodes,edges:[{id:'E1',from:'A',to:'B',oneWay:true},{id:'E2',from:'B',to:'C',oneWay:true}]};
  const route={factory,group:'route',number:1,selectorValue:1,layoutVersion:4,steps:[
    {rfidId:'I1',uid:0,action:1},{rfidId:'I2',uid:4294967295,action:5},{rfidId:'I2',uid:4294967295,action:13}
  ]};
  const readyMapping={...mapping,unused:'value',unusedRfid:0,unusedAction:0};
  const result=validateRoute(route,layout,4,cards,readyMapping);
  assert.equal(validateRoute(route,layout,4,cards,mapping).canPublish,false);
  assert.equal(result.canPublish,true);
  const sameUidElsewhere={...cards[1],id:'I3',factory:'NM2'};
  const sameCard=validateRoute(route,layout,4,[...cards,cards[1],sameUidElsewhere],readyMapping);
  assert.equal(sameCard.canPublish,true);
  const physicalDuplicate=validateRoute(route,layout,4,[...cards,{...sameUidElsewhere,factory}],readyMapping);
  assert.deepEqual(physicalDuplicate.issues.filter(issue=>issue.code==='duplicateUID').map(issue=>issue.step),[2,3]);
  const mismatched=validateRoute({...route,steps:[route.steps[0],{...route.steps[1],uid:123},route.steps[2]]},layout,4,cards,readyMapping);
  assert.deepEqual(mismatched.issues.filter(issue=>issue.code==='binding').map(issue=>issue.step),[2]);
  assert.deepEqual(result.edgeIds,['E1','E2']);
  assert.equal(validateRoute({...route,steps:[...route.steps].reverse()},layout,4,cards,mapping).canPublish,false);
  assert.equal(validateRoute(route,layout,5,cards,mapping).canPublish,false);
  assert.equal(validateRoute(route,layout,4,cards,{...mapping,termination:null}).canPublish,false);
});

test('Mock writes only authorized array words and commits only after exact readback',async()=>{
  const mock=createMockRouteTransfer();
  const program={steps:[step(4294967295,8)],mapping};
  const result=await mock.transfer('NM1',program);
  assert.equal(result.committed,true);
  assert.equal(result.rows[0].status,'Match');
  assert.equal(mock.read('NM1')[1053],undefined);
  assert.equal(mock.read('NM3')[1002],undefined);
  const before=mock.read('NM1');
  const second={steps:[step(65536,2)],mapping};
  for(const scenario of ['mismatch','disconnect','timeout','busy','stale','offline','not-ready']) {
    assert.equal((await mock.transfer('NM1',second,scenario)).committed,false);
    assert.deepEqual(mock.read('NM1'),before);
  }
  assert.equal((await mock.transfer('NM1',second,'ok')).committed,true);
});

test('D20 does not imply active group and repeated RFID does not imply a step',()=>{
  const program={id:'2',group:'back',number:1,name:'Back 01',layoutVersion:4,mapping:{activeGroupValue:7},
    steps:[{uid:2147483648,action:6},{uid:2147483648,action:13}],edgeIds:['E']};
  const tags=values=>({telemetry:Object.entries(values).map(([signal,value])=>({signal,value,quality:'GOOD'}))});
  assert.deepEqual(projectRoute(tags({routeSelector:60,rfid:2147483648}),[program],4),{selectedRoute:60});
  const repeated=projectRoute(tags({routeSelector:60,activeGroup:7,activeRoute:1,rfid:2147483648}),[program],4);
  assert.equal(repeated.activeRoute.step,null);
  const explicit=projectRoute(tags({routeSelector:60,activeGroup:7,activeRoute:1,rfid:2147483648,activeStep:2}),[program],4);
  assert.equal(explicit.activeRoute.group,'back');
  assert.equal(explicit.activeRoute.step,2);
  assert.equal(explicit.activeRoute.activeAction,null);
  assert.equal(projectRoute(tags({activeGroup:7,activeRoute:1}),[program],5).activeRoute,undefined);
});
