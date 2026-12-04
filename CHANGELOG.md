# Changelog

## V0.4.4

- Cho phép PLC bàn thử độc lập cấp tuyến theo D20 với handshake để trống khi đã xác nhận đủ hai vùng ghi. Giữ bảo vệ endpoint, xác thực phiên bản tuyến, kiểm tra D20, đọc lại và chống ghi lặp. Kết nối vận hành tiếp tục dùng handshake.

- Phân biệt UID cũ trên bước tuyến với UID trùng giữa các thẻ vật lý. Bổ sung điền nhanh PLC Mapping để đối chiếu trước khi lưu. Phiên bản tuyến hợp lệ mới có thể xử lý lại lần ghi lỗi khi D20 giữ nguyên và PLC xác nhận sẵn sàng.

- Lưu RFID trực tiếp và tự đóng bảng chỉnh sửa. Đồng bộ UID vào bản chỉnh sửa của các tuyến theo ID thẻ, kiểm tra lại dữ liệu và giữ nguyên phiên bản dùng để cấp xuống PLC. RFID dùng ký hiệu chung trên các bản đồ.

- Mở trình sửa tại RFID trong bản đồ. Trang lập trình tuyến liệt kê mọi bước dùng thẻ và đồng bộ sửa, thêm, chèn, sao chép hoặc xóa với bảng tuyến. Trang Quản lý RFID sửa thuộc tính vật lý, hiển thị tuyến bị ảnh hưởng và giữ lịch sử khi xóa.
- Tách cảnh báo hình học khỏi lỗi dữ liệu PLC. Hiển thị UID cũ và lỗi mapping ở luồng cấp tuyến. AGV vận hành cần hình học đã xác nhận. PLC bàn thử độc lập vẫn cần mapping, vùng ghi, handshake và đọc lại khớp.
- Trang Cấp tuyến tự động hiển thị IP và kết quả đọc lại. Trước khi ghi, đối chiếu Request và xác nhận Busy, Done, Error đều bằng 0.

- Hợp nhất lưu và đưa tuyến vào sử dụng. Lưu hoặc khôi phục tuyến hợp lệ sẽ tạo phiên bản vận hành mới trong cùng giao dịch. Giữ phiên bản hợp lệ trước đó khi bản sửa có lỗi và đánh giá lại D20 đang giữ nguyên sau khi lưu.

- Tách nhận D20 từ polling khỏi quyền ghi tuyến. Kết nối Real Read/Write tự kiểm tra yêu cầu khi khởi động và khi kết nối lại, đối chiếu bộ nhớ PLC trước khi ghi, và hiển thị nguyên nhân chờ hoặc bị chặn.

- Backend tự cấp phiên bản tuyến đã công bố theo D20, với handshake theo AGV, chống ghi lặp qua restart, Batch Write, readback và lịch sử truyền. PLC Preview tiếp tục dùng để đối chiếu.

- Bảng diễn giải AGV_Status UINT16 lưu trong PostgreSQL. Có sẵn 10 mã D38 mặc định, cấu hình theo hệ thống, nhà máy hoặc AGV, lịch sử và cập nhật realtime qua WebSocket.

- Tạo sẵn bốn tag cho AGV mới ở mọi nhà máy: Battery D34, AGV_Status D38, Current_RFID D100 UINT32 và Route_ID D20. Bổ sung tín hiệu còn thiếu trên xe hiện có và giữ địa chỉ đã tùy chỉnh. Tag RFID dùng hai word liên tiếp và hiển thị UID thập phân.

- Gộp thao tác RFID và Action vào bảng tuyến. Thêm cột kỹ thuật tùy chọn, cảnh báo theo nhóm và mô phỏng theo hình học với Chạy, Tạm dừng, Dừng và tốc độ.
- Dùng Canvas chung trên các trang bản đồ. Hỗ trợ toàn màn hình, cuộn bảng riêng và kéo chiều cao.
- Theo đường LINE, POLYLINE và ARC qua các điểm kết nối. Chọn nhánh khi có nhiều đường và lưu lựa chọn trong từng bước. Bản nháp hỗ trợ Action chưa xác nhận.
- Chọn Simulation, Real Read Only hoặc Real Read/Write riêng từng AGV. Kết nối IPv4 nội bộ qua routing, lưu hiệu lực ngay và dùng cùng luồng cho bàn thử lẫn nhà máy. Phiên PLC mất kết nối tiếp tục hiển thị nguồn thật và chất lượng Offline hoặc Stale.
- Bổ sung PLC Monitor để đọc đơn lẻ hoặc liên tục, hiển thị Decimal/HEX, và ghi vùng D/R/M đã xác nhận. Quản lý Tag có quyền đọc/ghi, giá trị và chất lượng hiện tại. Bổ sung chẩn đoán TCP, SLMP và bộ đếm ghi.
- Ghi tuyến từ PLC Preview qua vùng được xác nhận theo AGV, kiểm tra tín hiệu sẵn sàng nếu cấu hình, đọc lại và ghi lịch sử. Đọc D20/RFID/Action và tải về bản nháp sau xác nhận. D20 được thao tác riêng.
- Gỡ trang, API và bộ phân công nhiệm vụ. Giữ bảng và dữ liệu lịch sử.
- Chrome xác minh FX5U thật với D20 = 0, 48 word RFID và 48 word Action đều bằng 0. Ghi tuyến, đọc lại và tải vào nháp đã qua kiểm thử tích hợp với Mock PLC. Ghi thật chờ vùng nhớ và mapping được xác nhận.

## V0.4.3

- Launcher chờ tiến trình cũ dừng HTTP, WebSocket và PLC trước khi chạy phiên mới. Khóa PostgreSQL được nhả đúng phiên và có thời gian thử lại giới hạn.
- Layout Designer hỗ trợ LINE liên tục theo mét, ORTHO và hướng bằng phím mũi tên, cung theo bán kính và góc, đo khoảng cách, bước lưới tùy chỉnh và độ dày layer.
- Lệnh R tạo RFID UINT32 theo tọa độ hoặc khoảng cách dọc đoạn line. Danh mục bổ sung Excel XML và kiểm tra tham chiếu tuyến trước khi xóa.
- Bỏ nhập PDF/DXF. Bản vẽ V0.4.2 giữ nguyên trên PostgreSQL và có thể xem hoặc tải lại theo phân quyền.
- Thêm trang PLC Read/Write, kiểm tra TCP độc lập và lịch sử đồng bộ. API ghi giữ trạng thái khóa cho tới khi vùng staging, handshake và vùng thử được xác nhận.
- FX5U thật trả End Code `0x0000` cho D20 và hai dải dữ liệu. D20 trả 10, hai dải 48 word trả 0. Phiên kiểm thử chỉ gửi lệnh đọc. Lần thử tiếp theo qua Website gặp timeout TCP khi Ethernet báo thiết bị chưa tiếp cận được.

## V0.4.2

- Thêm thư viện bản đồ nền PDF/DXF theo nhà máy, lưu tệp gốc và metadata trên PostgreSQL. Hỗ trợ xem trước, chọn trang, xoay, hiệu chỉnh tỷ lệ, công bố, lưu trữ và tạo bản nháp từ phiên bản cũ.
- Bổ sung các phép xấp xỉ Ellipse/Spline, hiển thị Dimension theo block và biên đa tuyến của Hatch. DXF nhập qua Web Worker và có báo cáo thực thể bỏ qua.
- Cho phép đặt RFID trực tiếp trên nền, chọn bắt điểm DXF và lập trình 24 bước trên PDF với cảnh báo khi hình học chưa kiểm chứng. Bản đồ Realtime dùng RFID đã đọc xác nhận để hiển thị AGV.
- Thêm chế độ PLC chỉ đọc theo AGV trong nhà máy Simulation, bộ đếm kết quả đọc và trạng thái Online, Offline, Stale, Simulation. PLC thật tiếp tục dùng trình điều khiển chỉ đọc.
- Sau khi Ethernet phục hồi, FX5U thật trả End Code `0x0000` cho D20 và hai dải 48 word. Một AGV thử ở chu kỳ 1.200 ms nhận D20 qua WebSocket trong khi nhà máy vẫn Simulation. Chưa đối chiếu GX Works3 hoặc xác nhận tải và vị trí trên thiết bị thật.

## V0.4.1

### A · Điểm khôi phục V0.4

- Sao lưu mã nguồn và PostgreSQL. Bộ hồi quy V0.4 đạt 24/24.

### B · Windows Native Development

- Thêm npm workspace gốc, Node Watch, SSE reload, cấu hình VS Code, kiểm tra môi trường và CLI PostgreSQL. Quy trình mặc định dùng PostgreSQL Windows.
- Đã kiểm tra restore trên PostgreSQL 16.16 native cổng 5433, tự tải lại Frontend, tự khởi động lại Backend và WebSocket reconnect.

### C · RFID và Action Library

- Thêm danh mục RFID UINT32, CSV/JSON, thao tác trên mặt bằng và đưa thẻ vào nháp CAD. Lưu UID bằng BIGINT có CHECK. Mỗi nhà máy có 14 Action cố định.

### D · Lập trình và phiên bản tuyến

- Seed 78 tuyến theo 5 nhóm, bảng tối đa 24 bước, kiểm tra graph có hướng, nháp, Publish, lịch sử, khôi phục và audit theo nhà máy.
- Thêm copy, đảo thứ tự, Undo/Redo, so sánh và mô phỏng hình học. Quyền Publish được cấp riêng cho kỹ sư.

### E · Mapping và Preview

- Mã hóa/giải mã hai thứ tự word, Action UINT16/UINT32, preview 24 bước, đọc đối chiếu SLMP và xuất CSV/JSON/MOV/DMOV. Bảo toàn D1050/D1051 và word lẻ Action UINT16.

### F · Giám sát tuyến và Mock Transfer

- Tách Route chọn qua D20 khỏi tuyến đang chạy. UID trùng trong tuyến cần chỉ số bước xác nhận. Thêm bộ đệm, readback, commit và các kịch bản lỗi trong Mock nội bộ.

### G · Nghiệm thu

- Thêm KPI và bảo trì. Bộ Node.js/PostgreSQL đạt 29/29 trên PostgreSQL Native, gồm SLMP loopback với UID 4294967295, readback và kiểm tra phân quyền. Chrome đã kiểm tra RFID, Route Editor, Preview, Mock Transfer, KPI, bảo trì và hồi quy CAD.
- Cutover dùng bản dump cuối chứa 2 bản nháp CAD. Đối chiếu 15 bảng nguồn trước migration không có khác biệt. Website dùng PostgreSQL Native cổng 5433 và đạt 29/29 khi Docker Desktop đã dừng. Volume nguồn được giữ lại.
- Máy nghiệm thu chạy PostgreSQL bằng tiến trình Windows native. Đăng ký Windows Service cần quyền quản trị.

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
