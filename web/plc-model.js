export const signals={
  rfid:['RFID hiện tại',200],targetRfid:['RFID đích',200],status:['Trạng thái AGV',200],autoMode:['Chế độ tự động',200],
  charging:['Đang sạc',200],cargo:['Có hàng',200],errorCode:['Mã lỗi PLC',200],emergencyStop:['Dừng khẩn',200],
  obstacle:['Phát hiện vật cản',200],overload:['Quá tải động cơ',200],rs485Error:['Lỗi RS485',200],
  heading:['Hướng xe',200],routeCode:['Mã tuyến xác nhận',200],heartbeat:['Nhịp PLC',200],
  routeSelector:['Route được chọn',200],activeGroup:['Nhóm tuyến đang thực hiện',200],
  activeRoute:['Số tuyến đang thực hiện',200],activeStep:['Bước PLC xác nhận',200],activeAction:['Action PLC báo',200],
  leftMotor:['Tốc độ động cơ trái',500],rightMotor:['Tốc độ động cơ phải',500],lineSensor:['Cảm biến dò line',500],
  pidError:['Sai số PID',500],pidOutput:['Đầu ra PID',500],
  speed:['Tốc độ AGV',500],running:['Đang chạy',200],stopped:['Đang dừng',200],waiting:['Đang chờ',200],
  motorState:['Trạng thái động cơ',500],voltage:['Điện áp pin',1000],current:['Dòng điện pin',1000],soc:['Mức pin SOC',2000],custom:['Thông số khác',5000]
};
export const defaultPlcTags = {
  soc: {name:'Battery',address:'D34',type:'UINT16',unit:'%'},
  status: {name:'AGV_Status',address:'D38',type:'UINT16'},
  rfid: {name:'Current_RFID',address:'D100',type:'UINT32',wordOrder:'low-high'},
  routeSelector: {name:'Route_ID',address:'D20',type:'UINT16'}
};

export const dataTypes=['BOOL','INT16','UINT16','INT32','UINT32','FLOAT32'];
export const connectionDefaults={
  host:'',port:5000,network:0,pc:255,moduleIo:1023,station:0,monitoringTimer:16,pollInterval:1000,
  connectTimeout:3000,readTimeout:1500,heartbeatTimeout:5000,mode:'read-only',enabled:false,writeRegions:'',handshakeAddress:'',handshakeValue:0
};
