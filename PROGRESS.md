# AGV FMS V0.4.4

## Trạng thái bàn giao

- Website dùng chung một luồng PLC cho bàn thử và nhà máy. Mỗi AGV chọn Simulation, Real Read Only hoặc Real Read/Write. IP, cổng, SLMP routing, timeout, polling, vùng ghi và tín hiệu sẵn sàng lưu trong PostgreSQL Native.
- PLC Monitor hỗ trợ đọc một lần hoặc định kỳ và hiển thị Decimal/HEX. Địa chỉ D/R/M được phép ghi khi nằm trong vùng đã xác nhận của AGV. X/Y dùng để giám sát.
- PLC Preview đọc D20, RFID và Action. Luồng ghi tuyến có xác nhận, đọc lại, lưu lịch sử và kiểm tra tín hiệu sẵn sàng nếu đã cấu hình. Luồng tải PLC vào bản nháp xác minh dữ liệu chưa đổi trước khi lưu. Giữ các vùng đệm của bảng tuyến.
- Đã sao lưu PostgreSQL trước khi chỉnh sửa tại `backups/agv-fms-before-unified-plc.dump`. Schema và dữ liệu hiện có được giữ lại.

## Kiểm thử

- Nút Lưu tuyến tự đưa phiên bản hợp lệ vào sử dụng. Bộ kiểm thử tích hợp giữ bản hợp lệ sau lần lưu có lỗi, kiểm tra khôi phục và cấp lại khi D20 giữ nguyên sau khi PLC xác nhận sẵn sàng. Đạt 44/44 kiểm thử. FX5U thật đọc D20 = 1 và mỗi vùng RFID/Action gồm 48 word bằng 0. Route 01 của NM3 vẫn có lỗi mapping và hình học nên chưa thực hiện ghi thật.

- Sửa điều kiện từng bỏ qua D20 khi AGV thiếu cờ tự cấp. Chrome nhận D20 = 1 từ FX5U thật trước và sau khi khởi động lại, tìm đúng Route 01 (nháp 2, 10 bước) tại NM3. Sau khi D20 được đặt lại 1, PLC thật trả các khối RFID/Action gồm 48 word bằng 0 mỗi vùng, với End Code 0x0000. Chrome cũng nhận D20 = 2 và Route 02 (nháp 0, 0 bước), trước và sau thao tác ngắt/kết nối lại phiên SLMP. Toàn bộ 44 kiểm thử đạt, gồm đối chiếu trên kết nối mới và chỉ ghi lại sau khi PLC xác nhận điều kiện nhận tuyến. Chưa thực hiện ghi thật vì thiếu phiên bản công bố, mapping xác nhận, vùng ghi và handshake.

- Thêm tự động cấp Route 01–60 theo D20 với handshake Request/Busy/Done/Error, Batch Write, đọc lại và lịch sử qua restart. FX5U NM3-AGV-1 đọc D20 = 1, End Code 0x0000. Vùng ghi, địa chỉ handshake, Word Order, quy ước kết thúc và tuyến công bố của NM3 còn chờ xác nhận. Auto đang tắt trên PLC thật. Kiểm thử tích hợp trên hai Mock PLC xác nhận Route 01/02/10/60, đổi D20 giữa lần ghi, readback sai, mất kết nối, chống lặp và giữ trạng thái qua restart.

- Bảng AGV_Status D38 có 10 mã mặc định trong PostgreSQL. Chrome đối chiếu Dashboard, danh sách, bản đồ, chi tiết AGV và lịch sử. FX5U trả D38 = 1, End Code `0x0000`, tương ứng Đang chạy (#22c55e). Kiểm thử tích hợp xác minh chỉnh sửa theo phạm vi, mã chưa định nghĩa, WebSocket và cấu hình sau khi backend khởi động lại.

- Cập nhật bộ tag chuẩn cho 15 AGV tại 5 nhà máy. FX5U trả Battery 91%, AGV_Status 0, Route_ID 10 và Current_RFID 2216953771. UID này chưa có mục đang hoạt động trong danh sách RFID NM3. Chrome xác nhận D100 UINT32 là một tag. Bộ kiểm thử hiện đạt 44/44.

- Chrome đã lưu `NM3-AGV-1` ở Real Read/Write với polling 1.000 ms. Hai AGV NM3 còn lại tiếp tục mô phỏng. Thao tác ngắt kết nối đưa xe thử về Offline, nguồn PLC.
- FX5U trả End Code `0x0000`, `D20 = 0`, `D1002–D1049` gồm 48 word bằng 0 và `D1052–D1099` gồm 48 word bằng 0. Mẫu toàn số 0 chưa xác nhận được Word Order.
- FX5U thật đã tự kết nối lại sau khi ngắt đường TCP ở relay loopback kiểm thử. Trong thời gian ngắt, xe Offline và vẫn dùng nguồn PLC.
- Mock PLC đã xác minh D/R/M, UID UINT32 4.294.967.295, kiểm tra handshake, ghi tuyến nháp, đọc lại, nhập kết quả vào nháp và không gửi lại lệnh ghi khi timeout. Toàn bộ 43 kiểm thử đạt, gồm kiểm thử tích hợp PostgreSQL.
- Sau khi khởi động lại, PostgreSQL giữ chế độ Real Read/Write, trạng thái bật và polling 1.000 ms cho NM3-AGV-1. HTTP trả 200 và lịch sử nhận mẫu D20 mới bằng 0.

## Cần xác nhận tại PLC thật

- Vùng D/R/M dùng để ghi thử theo từng AGV.
- Word Order của RFID và kiểu Action đang chạy trong chương trình PLC. Mapping lưu ở NM3 đang chọn UINT32 cho Action, Word Order và quy tắc xử lý ô trống vẫn để trống.
- Các địa chỉ RFID hiện tại, telemetry, tín hiệu sẵn sàng, và thanh ghi chọn Back/Wait/Charging/Out nếu sử dụng các nhóm này.
- Chỉ sau khi xác nhận vùng thử và mapping mới thực hiện ghi thật và nghiệm thu Readback. Phiên kiểm thử hiện tại chỉ gửi lệnh đọc tới FX5U.
