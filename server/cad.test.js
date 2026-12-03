import {test} from 'node:test';
import assert from 'node:assert/strict';
import {SpatialIndex,arcThrough,entityBounds,makeDrawing,point,toWorld,zoomAt} from '../web/cad/model.js';
import {coordinates,cutLine,designerDistance,designerPoint,filletLines,intersectsBox,linearStation,objectSnap,offsetEntity,transform} from '../web/cad/edit.js';
import {readCadDxf,exportCadDxf} from '../web/cad/dxf.js';
import {convertUnit,exportCadSvg} from '../web/cad/files.js';
import {appendRoutes,diagnoseGraph,findPath,navigationGraph} from '../web/cad/navigation.js';
import {validLayout} from './validate.js';

test('CAD camera keeps the world point under the cursor during zoom',()=>{
  const camera={scale:2,x:10,y:20};
  const cursor=point(340,210);
  assert.deepEqual(toWorld(zoomAt(camera,cursor,1.5),cursor),toWorld(camera,cursor));
});

test('CAD index clips distant objects and includes arc extrema',()=>{
  const arc={id:'arc',type:'arc',...arcThrough(point(-2,0),point(0,2),point(2,0))};
  const line={id:'line',type:'line',points:[point(100,100),point(110,110)]};
  assert.deepEqual(entityBounds(arc),{minX:-2,minY:0,maxX:2,maxY:2});
  assert.deepEqual(new SpatialIndex([arc,line]).search({minX:-3,minY:1,maxX:1,maxY:3}),[arc]);
  const layers=makeDrawing({nodes:[],edges:[]}).cad.layers.map(layer=>layer.id);
  assert.ok(layers.includes('ANNOTATION')&&layers.includes('AGV_REALTIME')&&layers.includes('AGV_LINE'));
});

test('Designer uses metres for coordinates, decimal lengths and RFID stationing',()=>{
  assert.equal(designerDistance('0.25m','mm'),250);
  assert.equal(designerDistance('15mm','m'),.015);
  assert.deepEqual(designerPoint('@20,0','mm',point(-5,25)),point(19995,25));
  assert.deepEqual(designerPoint('@-15,0','m',point(0,0)),point(-15,0));
  const north=designerPoint('@10<90','m',point(0,0));
  assert.ok(Math.abs(north.x)<1e-12);
  assert.equal(north.y,10);
  assert.deepEqual(linearStation(point(0,0),point(20000,0),2500),point(2500,0));
  assert.equal(linearStation(point(0,0),point(20000,0),20001),null);
});

const line=(x,y,u,v)=>({type:'line',points:[point(x,y),point(u,v)]});
test('CAD numeric input, crossing selection and intersection snap',()=>{
  assert.deepEqual(coordinates('@20,10',point(5,3)),point(25,13));
  assert.deepEqual(coordinates('@10<0',point(2,2)),point(12,2));
  assert.deepEqual(coordinates('12',point(2,2),point(10,3),true),point(14,2));
  const cross=[line(-5,0,5,0),line(0,-5,0,5)];
  assert.deepEqual(objectSnap(point(.5,.5),cross,1,{intersection:true}),point(0,0));
  assert.equal(intersectsBox(cross[0],{minX:-2,minY:-1,maxX:2,maxY:1}),true);
  assert.equal(intersectsBox(line(-5,-5,5,5),{minX:-5,minY:2,maxX:-3,maxY:5}),false);
});

test('CAD fillet, offset, trim, extend and mirror geometry',()=>{
  const a=line(0,0,10,0),b=line(0,0,0,10);
  const join=filletLines({entity:a,p:point(4,0)},{entity:b,p:point(0,4)},2);
  assert.deepEqual(join.a.points[1],point(10,0));
  assert.ok(Math.abs(join.arc.c.x-2)<1e-8 && Math.abs(join.arc.c.y-2)<1e-8);
  assert.deepEqual(offsetEntity(a,point(5,4),2).points,[point(0,2),point(10,2)]);
  const cutter=line(5,-10,5,10);
  assert.deepEqual(cutLine(a,point(1,0),cutter,false).points,[point(5,0),point(10,0)]);
  assert.deepEqual(cutLine(line(1,0,2,0),point(2,0),cutter,true).points,[point(1,0),point(5,0)]);
  const arc={type:'arc',...arcThrough(point(-2,0),point(0,2),point(2,0))};
  assert.ok(transform(arc,p=>point(p.x,-p.y),1,true).sweep>0);
});

test('CAD import preserves DXF units, layer, nested block transforms and reporting',()=>{
  const source=[
    0,'SECTION',2,'HEADER',9,'$INSUNITS',70,6,0,'ENDSEC',
    0,'SECTION',2,'BLOCKS',0,'BLOCK',2,'B',10,1,20,2,
    0,'LINE',8,'0',10,1,20,2,11,2,21,2,0,'ENDBLK',
    0,'BLOCK',2,'B2',10,0,20,0,0,'INSERT',2,'B',10,3,20,4,41,-1,42,1,0,'ENDBLK',0,'ENDSEC',
    0,'SECTION',2,'ENTITIES',0,'INSERT',2,'B',8,'MACHINE',10,10,20,20,41,2,42,2,50,90,
    0,'INSERT',2,'B2',10,30,20,40,
    0,'ELLIPSE',8,'MACHINE',0,'MTEXT',8,'MACHINE',10,1,20,2,40,0.2,1,'AB\\PCD',
    0,'ENDSEC',0,'EOF'
  ].join('\n');
  const parsed=readCadDxf(source,{unit:'mm'});
  const [segment,nested,text]=parsed.entities;
  assert.equal(parsed.nativeUnit,'m');
  assert.deepEqual(segment.points,[point(10000,20000),point(10000,22000)]);
  assert.equal(segment.layer,'MACHINE');
  assert.deepEqual(nested.points,[point(33000,44000),point(32000,44000)]);
  assert.equal(text.text,'AB\nCD');
  assert.ok(parsed.warnings.some(warning=>warning.includes('ELLIPSE')));
});

test('CAD DXF/SVG export round trip and scale conversion',()=>{
  const layout=makeDrawing({nodes:[{id:'P1',x:500,y:-300}],edges:[]});
  layout.cad.entities=[
    {id:'L1',layer:'WALL',...line(0,0,1000,0)},
    {id:'C1',layer:'COLUMN',type:'circle',c:point(200,300),r:40},
    {id:'T1',layer:'MACHINE',type:'text',p:point(400,400),text:'Xưởng <2>',height:20,rotation:0}
  ];
  const metric=convertUnit(layout,'m');
  assert.equal(metric.nodes[0].x,.5);
  assert.equal(metric.cad.entities[0].points[1].x,1);
  const imported=readCadDxf(exportCadDxf(metric),{unit:'mm'});
  assert.equal(imported.entities[1].r,40);
  assert.equal(imported.entities[2].text,'Xưởng <2>');
  assert.match(exportCadSvg(metric),/Xưởng &lt;2&gt;/);
});

test('CAD and graph stay separate until conversion, with precise arc and polyline lengths',()=>{
  const draft=makeDrawing({nodes:[],edges:[]});
  const two={...line(0,0,10,0),type:'polyline',points:[point(0,0),point(10,0),point(10,10)]};
  const arc={type:'arc',...arcThrough(point(10,10),point(20,0),point(30,10))};
  draft.cad.entities=[{...two,id:'CAD-1',layer:'WALL'},{...arc,id:'CAD-2',layer:'WALL'}];
  assert.equal(navigationGraph(draft).links.size,0);
  let id=0;
  const {layout,added}=appendRoutes(draft,[two,arc],()=>String(++id));
  assert.equal(added,3);
  assert.equal(layout.nodes.length,4);
  assert.equal(validLayout(layout),true);
  const graph=navigationGraph(layout);
  const result=findPath(graph,'P1','P4',{algorithm:'astar'});
  assert.deepEqual(result.path,['P1','P2','P3','P4']);
  assert.ok(Math.abs(result.length-(20+10*Math.PI))<1e-8);
  assert.equal(result.cost,findPath(graph,'P1','P4').cost);
  layout.edges[2].oneWay=true;
  assert.equal(findPath(navigationGraph(layout),'P4','P1'),null);
  assert.match(diagnoseGraph(layout,'P4').warnings.join(' '),/không thể đến/);
});

test('A* respects explicit low cost, disabled routes and speed limits',()=>{
  const layout={cad:{unit:'m'},nodes:[
    {id:'A',x:0,y:0},{id:'B',x:1,y:0},{id:'C',x:0,y:1},{id:'D',x:1,y:1}
  ],edges:[
    {from:'A',to:'B',cost:30},{from:'B',to:'D',cost:2},
    {from:'A',to:'C',cost:1,maxSpeed:50},{from:'C',to:'D',cost:1},{from:'A',to:'D',cost:0,enabled:false}
  ]};
  const result=findPath(navigationGraph(layout,{speed:100}),'A','D',{algorithm:'astar'});
  assert.deepEqual(result.path,['A','C','D']);
  assert.equal(result.cost,2);
  assert.equal(result.travelTime,30000);
  assert.equal(validLayout({...layout,edges:[...layout.edges,{from:'Z',to:'A'}]}),false);
});

test('CAD validates 10,000 entities, 60 call buttons and 70 waiting points',()=>{
  const layout=makeDrawing({nodes:[],edges:[]});
  for(let i=1;i<=70;i++) layout.nodes.push({type:'wait',layer:'WAITING',id:'W'+i,x:i*2,y:0});
  for(let i=1;i<=60;i++) layout.nodes.push({type:'call',layer:'CALL_BUTTON',id:'C'+i,x:i*2,y:2,
    buttonCode:'B'+i,callPoint:'W'+i,priority:i,plcAddress:'D'+(1000+i)});
  layout.cad.entities=Array.from({length:10000},(_,i)=>{
    const x=(i%100)*10,y=Math.floor(i/100)*10;
    return {id:'L'+i,layer:'WALL',...line(x,y,x+3,y+4)};
  });
  assert.equal(validLayout(layout),true);
  const result=new SpatialIndex(layout.cad.entities).search({minX:0,minY:0,maxX:5,maxY:5});
  assert.deepEqual(result.map(entity=>entity.id),['L0']);
  layout.nodes[70].buttonCode='B2';
  assert.equal(validLayout(layout),false);
});
