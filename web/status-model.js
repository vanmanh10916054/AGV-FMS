export const statusIcons={pause:'Tạm dừng',play:'Chạy',alert:'Cảnh báo',charge:'Pin',arrow:'Mũi tên',
  layers:'Hàng hóa',agv:'AGV',map:'Bản đồ',settings:'Cài đặt',offline:'Mất kết nối'};
export const statusGroups={idle:'Dừng / chờ',busy:'Đang hoạt động',charging:'Sạc',fault:'Cảnh báo / lỗi',other:'Khác'};
export const statusColor=value=>typeof value==='string'&&/^#[a-f\d]{6}$/i.test(value)?value:'#94a3b8';
