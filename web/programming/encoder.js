import {actions,MAX_STEPS,validUID,formatUID} from './model.js';
export const RFID_START=1002;
export const ACTION_START=1052;
const validWord=value=>Number.isInteger(value)&&value>=0&&value<=65535;
const orders=['low-high','high-low'];
export function splitWords(value,order) {
  if(!validUID(value)||!orders.includes(order)) throw Error('UID hoặc thứ tự word không hợp lệ.');
  const low=value%65536,high=Math.floor(value/65536);
  return order==='high-low'?[high,low]:[low,high];
}
export function joinWords(words,order) {
  if(!Array.isArray(words)||words.length!==2||!words.every(validWord)||!orders.includes(order)) throw Error('Cần hai word UINT16 hợp lệ.');
  const [a,b]=words;
  return order==='high-low'?a*65536+b:b*65536+a;
}
export function stepAddress(index) {
  if(!Number.isInteger(index)||index<0||index>=MAX_STEPS) throw Error('Chỉ số bước ngoài phạm vi 0–23.');
  return {rfid:RFID_START+2*index,action:ACTION_START+2*index};
}
function checked(steps,draft=false) {
  if(!Array.isArray(steps)||steps.length>MAX_STEPS||steps.some((step,index)=>
    !validUID(step?.uid)||(!(draft&&step.action===null)&&(!Number.isInteger(step.action)||!Object.hasOwn(actions,step.action)))||
    step.sequence!==undefined&&step.sequence!==index+1)) throw Error('Tuyến có UID, mã chức năng hoặc thứ tự không hợp lệ.');
}
export function encodeRfidArray(steps,mapping,draft=false) {
  checked(steps,draft);
  return Array.from({length:MAX_STEPS},(_,i)=>{
    const value=steps[i]?.uid??(mapping.unused==='value'?mapping.unusedRfid:null);
    return value===null?null:splitWords(value,mapping.wordOrder);
  });
}
export function encodeActionArray(steps,mapping,draft=false) {
  checked(steps,draft);
  if(!['UINT16','UINT32'].includes(mapping.actionType)) throw Error('Cần chọn kiểu dữ liệu Action.');
  return Array.from({length:MAX_STEPS},(_,i)=>{
    const value=steps[i]?steps[i].action:(mapping.unused==='value'?mapping.unusedAction:null);
    if(value===null) return null;
    if(mapping.actionType==='UINT32') return splitWords(value,mapping.wordOrder);
    if(!validWord(value)) throw Error('Giá trị Action UINT16 ngoài phạm vi.');
    return [value];
  });
}
export const decodeRfidArray=(words,order)=>words.map(pair=>pair===null?null:joinWords(pair,order));
export const decodeActionArray=(words,type,order)=>{
  if(!['UINT16','UINT32'].includes(type)) throw Error('Kiểu Action không hợp lệ.');
  return words.map(pair=>{
    if(pair===null) return null;
    if(type==='UINT32') return joinWords(pair,order);
    if(!Array.isArray(pair)||pair.length!==1||!validWord(pair[0])) throw Error('Action cần một word UINT16.');
    return pair[0];
  });
};
export function safeMemoryAddress(address,mapping) {
  return Number.isInteger(address)&&(address>=RFID_START&&address<RFID_START+48||
    address>=ACTION_START&&address<ACTION_START+48&&(mapping.actionType==='UINT32'||(address-ACTION_START)%2===0));
}
export function generatePlcPreview(steps,mapping,readback={}) {
  checked(steps,true);
  let rfids,actionWords;
  if(orders.includes(mapping.wordOrder)) rfids=encodeRfidArray(steps,mapping,true);
  if(['UINT16','UINT32'].includes(mapping.actionType)&&(mapping.actionType==='UINT16'||orders.includes(mapping.wordOrder))) {
    actionWords=encodeActionArray(steps,mapping,true);
  }
  return Array.from({length:MAX_STEPS},(_,i)=>{
    const step=steps[i],{rfid,action}=stepAddress(i);
    const rfidWords=rfids?.[i]??null,actWords=actionWords?.[i]??null;
    const readRfidWords=[readback[rfid],readback[rfid+1]];
    const readActionWords=mapping.actionType==='UINT32'?[readback[action],readback[action+1]]:[readback[action]];
    const cells=[...(rfidWords??[]).map((value,n)=>({address:rfid+n,value})),...(actWords??[]).map((value,n)=>({address:action+n,value}))];
    const status=step?.action===null||!cells.length||cells.some(cell=>!validWord(readback[cell.address]))?'Unknown':
      cells.some(cell=>readback[cell.address]!==cell.value)?'Mismatch':'Match';
    return {sequence:i+1,cardNumber:step?.cardNumber??null,uid:step?.uid??null,hex:formatUID(step?.uid,true),
      low:step?step.uid%65536:null,high:step?Math.floor(step.uid/65536):null,rfidAddress:'D'+rfid+'–D'+(rfid+1),
      actionAddress:'D'+action+(mapping.actionType==='UINT32'?'–D'+(action+1):''),action:step?.action??null,
      rfidWords,actionWords:actWords,serverRfid:rfidWords?joinWords(rfidWords,mapping.wordOrder):null,
      serverAction:actWords?(mapping.actionType==='UINT32'?joinWords(actWords,mapping.wordOrder):actWords[0]):null,
      plcRfid:readRfidWords.every(validWord)&&orders.includes(mapping.wordOrder)?joinWords(readRfidWords,mapping.wordOrder):null,
      plcAction:readActionWords.every(validWord)&&['UINT16','UINT32'].includes(mapping.actionType)?
        (mapping.actionType==='UINT32'&&orders.includes(mapping.wordOrder)?joinWords(readActionWords,mapping.wordOrder):
          mapping.actionType==='UINT16'?readActionWords[0]:null):null,status,cells};
  });
}
export const compareRouteData=(rows)=>rows.filter(row=>row.cells.length).every(row=>row.status==='Match')&&rows.some(row=>row.cells.length);
export function gxPreview(rows) {
  const lines=['// Bản xem trước dữ liệu. Kiểm tra chế độ và địa chỉ trong GX Works3.'];
  for(const row of rows) for(const cell of row.cells) {
    const hex=cell.value.toString(16).toUpperCase().padStart(4,'0');
    lines.push('MOV H'+hex+' D'+cell.address);
  }
  // MOV word-by-word applies the chosen order, including High Word First.
  // DMOV describes a contiguous low-first pair only, never the action padding.
  for(const row of rows) {
    if(row.rfidWords?.length!==2) continue;
    const address=row.cells[0]?.address;
    const packed=joinWords(row.rfidWords,'low-high').toString(16).toUpperCase().padStart(8,'0');
    lines.push('// Tương đương theo bit trong hai word: DMOV H'+packed+' D'+address);
  }
  return lines.join('\n');
}
