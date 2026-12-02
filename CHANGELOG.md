# Changelog

## V0.4

### A · SLMP Binary 3E

- Driver đọc Word và Bit `0401`, giữ TCP, xác minh header và end code, giới hạn số điểm, xử lý phân mảnh và reconnect sau timeout.
- Mock PLC chỉ lắng nghe loopback. Kiểm thử tại mốc A đạt 18/18.

### B · Kết nối và tag PLC

- PostgreSQL lưu cấu hình theo AGV, tag và mẫu dùng chung. Kiểm tra quyền kỹ sư được cấp riêng và danh sách IP/CIDR theo cổng ở Backend.
- Thêm màn hình Kết nối PLC và Quản lý tag. Bộ kiểm thử tại mốc B đạt 20/20.

### C · Polling và telemetry

- Bộ lập lịch gom tag liền kề, dùng chu kỳ riêng, ưu tiên tín hiệu quan trọng và phân lệch thời điểm đọc. TCP, request đồng thời, retry/backoff và probe có giới hạn chung.
- Cache giữ timestamp và chất lượng GOOD/STALE/BAD. WebSocket tiếp tục kiểm tra quyền theo nhà máy. Bộ kiểm thử tại mốc C đạt 22/22, gồm nhiều Mock PLC mất kết nối đồng thời.

### D · Bản đồ và chi tiết AGV

- Bản đồ lấy vị trí PLC từ RFID đã xác nhận, giữ điểm cuối khi RFID mới chưa ánh xạ và đánh dấu dữ liệu cũ. Hướng, đích và tuyến chỉ hiện khi có tag hợp lệ. Click AGV để mở chi tiết tag.
- Bộ Node.js/PostgreSQL đạt 23/23. Chrome đã kiểm tra form kết nối, tag, tuyến xác nhận, RFID lạ và chi tiết AGV dùng Mock.

### E · Cảnh báo, chẩn đoán và lịch sử

- Thêm cảnh báo PLC chống lặp, vòng đời, xác nhận và lịch sử. Các mẫu GOOD được lấy theo chu kỳ, thời gian lưu cấu hình qua biến môi trường. Dữ liệu tốc độ cao ở cache.
- Thêm chẩn đoán TCP, độ trễ, timeout, reconnect, end code và sự kiện truyền thông. Giữ nhật ký V0.3 và tiếp tục chế độ Simulation.
- Kiểm thử đạt 24/24 với Node.js/PostgreSQL, gồm phân quyền và bằng chứng Mock chỉ nhận batch read. Chrome đã kiểm tra từ kết nối đến cảnh báo, xu hướng lịch sử và hồi quy Layout Editor.

## V0.3

### A · Không gian làm việc CAD

- Thêm workspace CAD, Ribbon, thanh lệnh, Status Bar, panel thu gọn và chế độ toàn màn hình.
- Canvas 2D có zoom quanh con trỏ, pan, Zoom Extents và lưới. Tách lớp cảnh và lớp thao tác, dùng spatial index để loại đối tượng ngoài khung.
- Layer Manager có 10 layer mặc định cho bản vẽ AGV. Kiểm thử tại mốc A gồm 8 bài Node.js/PostgreSQL và Chrome.

### B · Công cụ và lệnh CAD

- Thêm LINE, POLYLINE, ARC, CIRCLE, RECTANGLE, DIMENSION, MOVE, COPY, ROTATE, MIRROR, SCALE, OFFSET, FILLET, TRIM, EXTEND và DELETE.
- Hỗ trợ tọa độ tuyệt đối/tương đối, nhập cực, Ortho, Osnap, chọn Window/Crossing, kéo thả, hoàn tác/làm lại.
- FILLET dùng hai đoạn thẳng. TRIM và EXTEND chỉnh đoạn thẳng theo biên thẳng hoặc cong. Kiểm thử tại mốc B gồm 10 bài Node.js/PostgreSQL và Chrome.

### C · Trao đổi bản vẽ

- Nhập DXF ASCII qua Web Worker, giữ tọa độ và chuyển đúng mm/m. Đọc layer, hình học 2D, chữ và block lồng với phép dịch, xoay, tỷ lệ và đối xứng.
- SVG, PNG, JPG và WebP được đặt làm nền có thể khóa. Xuất JSON, SVG và hình học DXF.
- Hiển thị entity DXF chưa hỗ trợ. Cung được xấp xỉ khi block biến dạng tròn thành ellipse. Kiểm thử tại mốc C gồm 12 bài Node.js/PostgreSQL và Chrome.

### D · Navigation Graph

- Bổ sung điểm RFID, chờ, sạc, lấy/giao hàng, máy, giao điểm, chuyển làn, nút gọi và vùng giao thông. Đường CAD chỉ tham gia graph khi được chuyển đổi.
- Tính chiều dài đường thẳng, đa tuyến và cung, có hướng chạy, tốc độ giới hạn, chi phí và cờ cho phép. Dijkstra và A* dùng cùng dữ liệu với bộ mô phỏng.
- Kiểm tra RFID trùng, tuyến đứt, điểm rời và điểm không thể đến. Chrome đã mô phỏng tuyến một chiều. Bộ Node.js/PostgreSQL đạt 14/14 ở mốc D.

### E · Lưu trữ và nghiệm thu

- PostgreSQL lưu bản nháp chung, bản công bố và các bản lưu trữ theo nhà máy. Migration chụp bản hiện hành và giữ nguyên dữ liệu cũ.
- Tự lưu, cảnh báo thay đổi chưa lưu, phát hiện xung đột qua revision, khôi phục thành nháp và công bố trong giao dịch. API chỉ cấp quyền sửa theo nhà máy.
- Bộ mô phỏng chỉ nạp phần graph của bản công bố. Driver FX5U giữ nguyên khung SLMP batch read.
- Kiểm thử đạt 15/15 bằng Node.js/PostgreSQL. Chrome kiểm tra các công cụ vẽ/chỉnh sửa, nhập và xuất, mô phỏng tuyến, tự lưu, hai phiên sửa trùng, công bố và khôi phục. Kiểm tra dữ liệu mẫu với 10.000 entity, 60 nút gọi và 70 điểm chờ.

## V0.2

- Giao diện SCADA tiếng Việt, phân quyền theo nhà máy, dashboard, mô phỏng, WebSocket và đọc SLMP FX5U.
