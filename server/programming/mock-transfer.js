import {HttpError} from '../validate.js';
import {compareRouteData,generatePlcPreview,safeMemoryAddress} from '../../web/programming/encoder.js';

const faultScenarios=new Set(['ok','mismatch','disconnect','timeout','busy','not-ready','stale','offline']);
export function createMockRouteTransfer() {
  const stores=new Map();
  const active=new Set();
  return {
    async transfer(factory,program,scenario='ok') {
      if(!faultScenarios.has(scenario)) throw new HttpError(400,'Kịch bản Mock không hợp lệ.');
      if(active.has(factory)) throw new HttpError(409,'Mock đang có giao dịch.');
      const expected=generatePlcPreview(program.steps,program.mapping);
      const words=expected.flatMap(row=>row.cells);
      if(!words.length||words.some(cell=>!safeMemoryAddress(cell.address,program.mapping))) {
        throw new HttpError(400,'Mock chỉ nhận hai mảng RFID và Action đã xác nhận.');
      }
      active.add(factory);
      const phases=['Kiểm tra phiên bản'];
      try {
        if(scenario==='offline'||scenario==='stale'||scenario==='busy'||scenario==='not-ready') {
          return {status:'refused',phases:[...phases,{
            offline:'Mock Offline',stale:'Dữ liệu Mock đã cũ',busy:'Mock đang thực hiện tuyến', 'not-ready':'Mock chưa cho phép nhận tuyến'
          }[scenario]],committed:false};
        }
        const prior=stores.get(factory)??{};
        const staging={...prior};
        phases.push('Mock sẵn sàng','Handshake Mock');
        for(const cell of words) {
          if(cell.address>=1052&&(scenario==='disconnect'||scenario==='timeout')) {
            return {status:scenario,phases:[...phases,'Đã ghi RFID vào bộ đệm','Hủy bộ đệm Mock'],committed:false};
          }
          staging[cell.address]=cell.value;
        }
        phases.push('Đã ghi RFID','Đã ghi Action','Readback');
        if(scenario==='mismatch') {
          const address=words[0].address;
          staging[address]=(staging[address]+1)%65536;
        }
        const rows=generatePlcPreview(program.steps,program.mapping,staging);
        if(!compareRouteData(rows)) return {status:'mismatch',phases:[...phases,'Đối chiếu sai','Hủy bộ đệm Mock'],rows,committed:false};
        phases.push('Mock xác nhận','Commit Mock');
        stores.set(factory,staging);
        return {status:'committed',phases,rows,committed:true};
      } finally {active.delete(factory);}
    },
    read(factory) {return {...stores.get(factory)};}
  };
}
