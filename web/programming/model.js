export const MAX_UID=4294967295;
export const MAX_STEPS=24;
export const nextCardNumber=cards=>1+cards.reduce((highest,card)=>Math.max(highest,card.cardNumber),0);
export const groups={
  route:{label:'Route',count:60},back:{label:'Back',count:3},wait:{label:'Wait',count:6},
  charging:{label:'Charging',count:3},out:{label:'Out',count:6}
};
const action=(name,icon,color)=>({name,icon,color,description:'Mã chức năng RFID trong chương trình PLC: '+name+'.'});
export const actions={
  1:action('Rẽ trái','↰','#67a7fe'),2:action('Trái 10s GT','↰','#67a7fe'),3:action('Trái 10s TT','↰','#67a7fe'),
  4:action('Trái 5s phải 5s','↔','#67a7fe'),5:action('Rẽ phải','↱','#43d69a'),6:action('Phải 10s GT','↱','#43d69a'),
  7:action('Phải 10s TT','↱','#43d69a'),8:action('Phải 5s trái 5s','↔','#43d69a'),9:action('Chỉ thẳng','↑','#31ceb9'),
  10:action('Giảm tốc','↓','#f7bd66'),11:action('Giảm tốc 10s','↓','#f7bd66'),12:action('Nhả hàng','⇩','#c29bf4'),
  13:action('Dừng','■','#fb7d87'),14:action('Dừng 100s','■','#fb7d87')
};
export const validUID=value=>Number.isInteger(value)&&value>=0&&value<=MAX_UID;
export function parseUID(value) {
  if(typeof value==='number') return validUID(value)?value:NaN;
  if(typeof value!=='string'||!/^(?:0x[0-9a-f]{1,8}|[0-9]{1,10})$/i.test(value.trim())) return NaN;
  const parsed=Number(value.trim());
  return validUID(parsed)?parsed:NaN;
}
export const formatUID=(value,hex=false)=>validUID(value)?hex?'0x'+value.toString(16).toUpperCase().padStart(8,'0'):String(value):'—';
export const routeName=(group,number)=>groups[group].label+' '+String(number).padStart(2,'0');

export function encodeCsv(columns,rows) {
  const escape=value=>{
    let text=String(value??'');
    if(typeof value==='string'&&/^[=+\-@\t\r]/.test(value)) text="'"+text;
    return '"'+text.replaceAll('"','""')+'"';
  };
  return '\uFEFF'+[columns,...rows.map(row=>columns.map(key=>row[key]))].map(row=>row.map(escape).join(',')).join('\r\n');
}
export function parseCsv(source) {
  const text=source.replace(/^\uFEFF/,'');
  const rows=[];
  let row=[],cell='',quoted=false,closed=false;
  const push=()=>{row.push(cell);cell='';closed=false;};
  const line=()=>{push();if(row.some(Boolean)) rows.push(row);row=[];};
  for(let i=0;i<text.length;i++) {
    const c=text[i];
    if(quoted) {
      if(c!=='"') cell+=c;
      else if(text[i+1]==='"') {cell+='"';i++;}
      else {quoted=false;closed=true;}
    } else if(c===',' ) push();
    else if(c==='\n'||c==='\r') {if(c==='\r'&&text[i+1]==='\n') i++;line();}
    else if(c==='"'&&!cell&&!closed) quoted=true;
    else if(closed||c==='"') throw Error('CSV có dấu ngoặc kép không hợp lệ.');
    else cell+=c;
  }
  if(quoted) throw Error('CSV thiếu dấu đóng ngoặc kép.');
  if(row.length||cell||closed) line();
  const headers=rows.shift();
  if(!headers?.length||new Set(headers).size!==headers.length) throw Error('CSV thiếu tên cột hoặc có cột trùng.');
  return rows.map((record,index)=>{
    if(record.length!==headers.length) throw Error('CSV sai số cột tại hàng '+(index+2)+'.');
    return Object.fromEntries(headers.map((key,i)=>[key,record[i].replace(/^'(?=[=+\-@\t\r])/,'')]));
  });
}
