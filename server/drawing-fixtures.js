export function samplePdf() {
  const stream=(data,entries='')=>Buffer.concat([Buffer.from('<< /Length '+data.length+' '+entries+' >>\nstream\n'),data,Buffer.from('\nendstream')]);
  const objects=[
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 250 180] /Contents 4 0 R >>',
    stream(Buffer.from('0 0.45 0.8 rg 20 20 210 140 re f 1 1 1 RG 3 w 25 32 m 225 149 l S')),
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 250 180] /Resources << /XObject << /Scan 7 0 R >> >> /Contents 6 0 R >>',
    stream(Buffer.from('q 210 0 0 140 20 20 cm /Scan Do Q')),
    stream(Buffer.from([255,0,0,0,255,0,0,0,255,255,255,0]),'/Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8')
  ];
  const chunks=[Buffer.from('%PDF-1.7\n')],offsets=[];
  let size=chunks[0].length;
  for(const [i,object] of objects.entries()) {
    offsets.push(size);
    const chunk=Buffer.concat([Buffer.from((i+1)+' 0 obj\n'),Buffer.from(object),Buffer.from('\nendobj\n')]);
    chunks.push(chunk);size+=chunk.length;
  }
  chunks.push(Buffer.from('xref\n0 '+(objects.length+1)+'\n0000000000 65535 f \n'+
    offsets.map(offset=>String(offset).padStart(10,'0')+' 00000 n \n').join('')+
    'trailer\n<< /Size '+(objects.length+1)+' /Root 1 0 R >>\nstartxref\n'+size+'\n%%EOF\n'));
  return Buffer.concat(chunks);
}

export const sampleDxf=[
  0,'SECTION',2,'HEADER',9,'$INSUNITS',70,4,0,'ENDSEC',
  0,'SECTION',2,'TABLES',0,'LAYER',2,'AGV',62,3,6,'DASHED',0,'LAYER',2,'WALL',62,7,0,'ENDSEC',
  0,'SECTION',2,'BLOCKS',0,'BLOCK',2,'RACK',10,0,20,0,0,'LINE',8,'0',10,0,20,0,11,12,21,0,0,'ENDBLK',0,'ENDSEC',
  0,'SECTION',2,'ENTITIES',
  0,'LINE',8,'AGV',10,0,20,0,11,100,21,100,
  0,'ARC',8,'AGV',10,100,20,110,40,20,50,0,51,180,
  0,'INSERT',8,'WALL',2,'RACK',10,10,20,10,41,2,42,2,50,90,
  0,'ELLIPSE',8,'WALL',10,80,20,60,11,40,21,0,40,.5,
  0,'SPLINE',8,'WALL',70,0,71,2,40,0,40,0,40,0,40,1,40,1,40,1,10,0,20,0,10,50,20,100,10,100,20,0,
  0,'HATCH',8,'WALL',92,2,72,0,73,1,93,4,10,1,20,1,10,9,20,1,10,9,20,9,10,1,20,9,97,0,
  0,'XLINE',8,'WALL',10,1,20,1,0,'ENDSEC',0,'EOF',''
].join('\r\n');
