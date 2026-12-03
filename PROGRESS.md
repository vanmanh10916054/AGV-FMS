# AGV FMS V0.4.4

## Trạng thái bàn giao

- Website dùng chung một luồng PLC cho bàn thử và nhà máy. Mỗi AGV chọn Simulation, Real Read Only hoặc Real Read/Write. IP, cổng, SLMP routing, timeout, polling, vùng ghi và tín hiệu sẵn sàng lưu trong PostgreSQL Native.
- PLC Monitor hỗ trợ đọc một lần hoặc định kỳ và hiển thị Decimal/HEX. Địa chỉ D/R/M được phép ghi khi nằm trong vùng đã xác nhận của AGV. X/Y dùng để giám sát.
- PLC Preview đọc D20, RFID và Action. Luồng ghi tuyến có xác nhận, đọc lại, lưu lịch sử và kiểm tra tín hiệu sẵn sàng nếu đã cấu hình. Luồng tải PLC vào bản nháp xác minh dữ liệu chưa đổi trước khi lưu. Giữ các vùng đệm của bảng tuyến.
- Đã sao lưu PostgreSQL trước khi chỉnh sửa tại `backups/agv-fms-before-unified-plc.dump`. Schema và dữ liệu hiện có được giữ lại.

## Kiểm thử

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
