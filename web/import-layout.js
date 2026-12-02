const toRadians = degrees => degrees * Math.PI / 180;

function arc(x, y, radius, start, span) {
  const count = Math.max(2, Math.ceil(Math.abs(span) / (Math.PI / 12)));
  return Array.from({length: count + 1}, (_, index) => {
    const angle = start + span * index / count;
    return {x: x + radius * Math.cos(angle), y: y + radius * Math.sin(angle)};
  });
}

function polyline(vertices, closed) {
  const points = vertices.slice(0, 1);
  for (let i = 0; i < vertices.length - (closed ? 0 : 1); i++) {
    const a = vertices[i];
    const b = vertices[(i + 1) % vertices.length];
    const chord = Math.hypot(b.x - a.x, b.y - a.y);
    if (a.bulge && chord) {
      const offset = (1 - a.bulge * a.bulge) / (4 * a.bulge);
      const x = (a.x + b.x) / 2 - (b.y - a.y) * offset;
      const y = (a.y + b.y) / 2 + (b.x - a.x) * offset;
      points.push(...arc(x, y, Math.hypot(a.x - x, a.y - y), Math.atan2(a.y - y, a.x - x), 4 * Math.atan(a.bulge)).slice(1));
    } else points.push(b);
  }
  return points;
}

export function readDxf(source, box) {
  const lines = source.trim().split(/\r?\n/);
  const entities = [];
  let section = '';
  let current;
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number(lines[i].trim());
    const value = lines[i + 1].trim();
    if (code === 0) {
      if (value === 'SECTION' && lines[i + 2]?.trim() === '2') section = lines[i + 3]?.trim();
      if (value === 'ENDSEC') section = '';
      current = section === 'ENTITIES' ? {type: value, pairs: []} : null;
      if (current) entities.push(current);
    } else if (current) current.pairs.push([code, value]);
  }

  let paths = [];
  let oldPolyline;
  for (const {type, pairs} of entities) {
    const number = code => Number(pairs.find(pair => pair[0] === code)?.[1]);
    const point = (x,y) => ({x:number(x), y:number(y)});
    if (type === 'LINE') paths.push([point(10,20), point(11,21)]);
    if (type === 'CIRCLE' || type === 'ARC') {
      const start = type === 'ARC' ? number(50) : 0;
      const span = type === 'ARC' ? ((number(51) - start) % 360 + 360) % 360 : 360;
      if (number(40) > 0 && span > 0) paths.push(arc(number(10),number(20),number(40),toRadians(start),toRadians(span)));
    }
    if (type === 'LWPOLYLINE') {
      const vertices = [];
      for (const [code, value] of pairs) {
        if (code === 10) vertices.push({x:Number(value)});
        const last = vertices.at(-1);
        if (last && code === 20) last.y = Number(value);
        if (last && code === 42) last.bulge = Number(value);
      }
      paths.push(polyline(vertices, Boolean(number(70) & 1)));
    }
    if (type === 'POLYLINE') oldPolyline = {vertices:[], closed:Boolean(number(70) & 1), valid:!(number(70) & 88)};
    if (type === 'VERTEX' && oldPolyline?.valid) oldPolyline.vertices.push({...point(10,20), bulge:number(42)});
    if (type === 'SEQEND' && oldPolyline) {
      if (oldPolyline.valid) paths.push(polyline(oldPolyline.vertices, oldPolyline.closed));
      oldPolyline = null;
    }
  }
  paths = paths.filter(path => path.length > 1 && path.every(point => Number.isFinite(point.x) && Number.isFinite(point.y)));
  if (!paths.length) throw Error('DXF không có hình học 2D hỗ trợ. Hãy xuất DXF ASCII và bung các khối trước khi nhập.');
  let left = Infinity, right = -Infinity, bottom = Infinity, top = -Infinity, count = 0;
  for (const path of paths) for (const {x,y} of path) {
    left = Math.min(x,left);
    right = Math.max(x,right);
    bottom = Math.min(y,bottom);
    top = Math.max(y,top);
    count++;
  }
  if (count > 60000) throw Error('DXF có quá nhiều điểm. Hãy giảm chi tiết trước khi nhập.');
  const spanX = right - left || 1;
  const spanY = top - bottom || 1;
  const scale = Math.min(box.width / spanX, box.height / spanY);
  if (!Number.isFinite(scale) || scale <= 0) throw Error('Phạm vi tọa độ DXF không hợp lệ.');
  const width = Math.max(1,Math.round(spanX * scale));
  const height = Math.max(1,Math.round(spanY * scale));
  const x = Math.round(box.x + (box.width - width) / 2);
  const y = Math.round(box.y + (box.height - height) / 2);
  const coordinates = ({x:px,y:py}) => (x + (px - left) * scale).toFixed(1) + ' ' + (y + (top - py) * scale).toFixed(1);
  const rendered = [];
  for (const path of paths) {
    for (let i = 0; i < path.length - 1; i += 55) {
      rendered.push('M' + path.slice(i, i + 56).map(coordinates).join('L'));
    }
  }
  if (rendered.length > 8000) throw Error('DXF có quá nhiều đối tượng. Hãy giảm chi tiết trước khi nhập.');
  return {type:'dxf',x,y,width,height,paths:rendered};
}

async function readImage(file, box) {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    if (!image.naturalWidth || !image.naturalHeight) throw Error('Ảnh mặt bằng không có kích thước hợp lệ.');
    const canvas = document.createElement('canvas');
    const resize = Math.min(1, 1800 / Math.max(image.naturalWidth,image.naturalHeight));
    canvas.width = Math.max(1, Math.round(image.naturalWidth * resize));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * resize));
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
    let data = canvas.toDataURL('image/webp', .87);
    if (data.length > 3600000) data = canvas.toDataURL('image/webp', .65);
    if (data.length > 3600000) throw Error('Ảnh mặt bằng quá lớn sau khi chuyển đổi.');
    const scale = Math.min(box.width / canvas.width, box.height / canvas.height);
    const width = Math.max(1,Math.round(canvas.width * scale));
    const height = Math.max(1,Math.round(canvas.height * scale));
    return {type:'image',data,width,height,x:Math.round(box.x + (box.width - width) / 2),y:Math.round(box.y + (box.height - height) / 2)};
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function importBackground(file, box) {
  if (file.size > 12 * 1024 * 1024) throw Error('Tệp vượt giới hạn 12 MB.');
  if (/\.dxf$/i.test(file.name)) return readDxf(await file.text(), box);
  if (!/\.(svg|png|jpe?g|webp|gif|bmp|avif)$/i.test(file.name)) throw Error('Chọn tệp DXF, SVG hoặc ảnh mặt bằng.');
  const input = /\.svg$/i.test(file.name) ? new Blob([file], {type:'image/svg+xml'}) : file;
  return readImage(input, box);
}
