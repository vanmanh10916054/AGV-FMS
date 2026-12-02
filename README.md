# AGV FMS V0.4

Ứng dụng SCADA tiếng Việt cho đội xe AGV theo nhà máy. V0.4 đọc telemetry trực tiếp từ Mitsubishi FX5U qua SLMP TCP Binary 3E trên mạng Ethernet hoặc Wi-Fi Mesh nội bộ. Dashboard, Simulation, Layout Editor CAD và Navigation Graph tiếp tục dùng PostgreSQL và WebSocket. [Lịch sử thay đổi](CHANGELOG.md)

## Chạy lại dự án hiện có

Yêu cầu Node.js 22 trở lên và Docker Desktop. Chạy các lệnh sau trong PowerShell, từ thư mục chứa `compose.yaml`. Dừng phiên bản Node.js đang chạy bằng `Ctrl+C` trong cửa sổ server trước khi khởi động V0.4.

```powershell
Set-Location D:\Projects\AGV-FMS\agv-fms
docker ps --filter name=agv-fms-db-1
Set-Location server
npm ci
npm test
npm start
```

Nếu PostgreSQL đã chạy, dùng container và volume hiện tại. Nếu cần khởi động lại container, chạy từ thư mục chứa `compose.yaml` và nhập giá trị `POSTGRES_PASSWORD` đã dùng khi tạo database:

```powershell
$env:POSTGRES_PASSWORD = Read-Host 'Mật khẩu PostgreSQL hiện tại'
docker compose up -d
Remove-Item Env:POSTGRES_PASSWORD
```

Mở [http://localhost:3000](http://localhost:3000) và dùng tài khoản hiện tại. Với cơ sở dữ liệu mới, đặt mật khẩu PostgreSQL trước khi chạy Compose, sao chép `server/.env.example` thành `server/.env` rồi cấu hình `DATABASE_URL`, `JWT_SECRET` (ít nhất 32 ký tự) và `ADMIN_PASSWORD` (ít nhất 12 ký tự). URL-encode các ký tự đặc biệt trong mật khẩu ở `DATABASE_URL`. `ADMIN_PASSWORD` khởi tạo tài khoản `admin` khi tài khoản này chưa tồn tại. Có thể đặt `HOST=127.0.0.1` nếu chỉ dùng trên máy chạy Node.js.

Trước khi nâng cấp một database có dữ liệu, lưu bản sao PostgreSQL:

```powershell
docker exec agv-fms-db-1 pg_dump -U agv -d agv -Fc -f /tmp/agv-before-v04.dump
docker cp agv-fms-db-1:/tmp/agv-before-v04.dump .\agv-before-v04.dump
```

V0.3 chụp layout hiện hành của từng nhà máy thành bản công bố đầu tiên trong `layout_versions` và giữ nguyên revision hiện có. Tài khoản, nhà máy, layout vận hành, AGV và lịch sử nhiệm vụ tiếp tục dùng volume PostgreSQL hiện tại. Mỗi nhà máy có một bản nháp chung, lưu trong `cad_drafts`. `layouts` vẫn là bản công bố mà bộ mô phỏng, API trạng thái và bản đồ sử dụng. Chạy một tiến trình FMS trên mỗi schema. Dùng `docker compose stop` để dừng database và giữ volume.

Migration V0.4 bổ sung `plc_connections`, `plc_tags`, `plc_tag_templates`, `telemetry_history`, `communication_events` và `alarm_events`. Các cấu hình PLC cũ dùng địa chỉ IP số được nhập thành kết nối và ba tag SOC, RFID, trạng thái. Bảng `fault_log` cũ tiếp tục hiển thị trong **Lịch sử cảnh báo**.

## Thiết kế CAD

1. Chọn nhà máy rồi mở **Thiết kế Layout**. Dùng **Toàn màn hình** hoặc `Ctrl+0` để mở workspace CAD. Giữ chuột giữa để pan, dùng con lăn để zoom. **Vừa khung** hoặc `ZE` đặt lại khung theo bản vẽ.
2. Dùng Ribbon, toolbar hoặc Command Line. Nhập `120,30` cho tọa độ tuyệt đối, `@20,-10` cho độ dời và `@120<45` cho chiều dài và góc. Với lệnh có hướng, có thể nhập chiều dài theo hướng con trỏ. Trục Y CAD hướng lên trên.
3. Kéo vùng từ trái sang phải để chọn các hình nằm trọn trong vùng. Kéo từ phải sang trái để chọn cả hình cắt qua biên. Dùng `Shift` để thêm/bớt lựa chọn. Kéo trực tiếp các hình CAD đã chọn. Dùng `Ctrl+Z` và `Ctrl+Y` để hoàn tác hoặc làm lại.
4. `F7` bật/tắt lưới, `F8` bật/tắt Ortho, `F9` bật/tắt bắt lưới, `F3` bật/tắt Osnap. Chọn riêng Endpoint, Midpoint, Center, Intersection và Nearest trong **Thuộc tính**.
5. **Layer Manager** hỗ trợ đổi tên, màu, ẩn/hiện và khóa layer. Có thể xóa layer tùy chỉnh đã trống. Để chỉnh hình nguồn DXF hoặc chuyển hình thành tuyến, mở khóa layer tương ứng.

| Công cụ | Phím lệnh |
| --- | --- |
| LINE, POLYLINE, ARC, CIRCLE, RECTANGLE, DIMENSION | `L`, `PL`, `A`, `C`, `REC`, `DIM` |
| MOVE, COPY, ROTATE, MIRROR, SCALE | `M`, `CO`, `RO`, `MI`, `SC` |
| FILLET, TRIM, EXTEND, OFFSET, DELETE | `F`, `TR`, `EX`, `O`, `E` |

FILLET tạo cung tiếp tuyến giữa hai đoạn thẳng. TRIM và EXTEND chỉnh đoạn thẳng theo giao điểm với biên, gồm đường thẳng, đa tuyến hoặc cung. OFFSET hỗ trợ đoạn thẳng, cung, đường tròn và đa tuyến thẳng. DIMENSION ghi kích thước thẳng theo đơn vị bản vẽ.

### Nhập và xuất

- **DXF:** Nhập DXF ASCII 2D qua Web Worker, giới hạn tệp 12 MB và tối đa 20.000 đối tượng sau khi mở block. Đọc LINE, LWPOLYLINE, POLYLINE, ARC, CIRCLE, TEXT, MTEXT, Layer, BLOCK và INSERT. Giữ tọa độ Model Space, chuyển đúng tỷ lệ mm/m, đọc block lồng nhau có phép dịch, xoay, tỷ lệ và đối xứng. Cột trạng thái ghi rõ entity bị bỏ qua. Cung trong block tỷ lệ X/Y lệch được xấp xỉ bằng đa tuyến. Chữ định dạng phức tạp được đơn giản hóa. DWG, DXF nhị phân, đối tượng 3D và Paper Space nằm ngoài phạm vi. [Tham chiếu INSERT của Autodesk](https://help.autodesk.com/cloudhelp/2024/ENU/AutoCAD-DXF/files/GUID-28FA4CFB-9D5E-4880-9F11-36C97578252F.htm)
- **SVG, PNG, JPG:** Nền tham chiếu được khóa khi nhập. SVG giữ viewBox và kích thước vật lý khai báo nếu có. PNG/JPG mặc định 1 mm/pixel. Có thể mở khóa nền để nhập tọa độ và kích thước chính xác.
- **Xuất:** JSON chứa toàn bộ layout và graph. SVG có hình học cùng ảnh nền đang hiện. DXF xuất hình học 2D với layer và đơn vị, dùng đường và chữ cho DIMENSION. Bản xuất DXF mang hình học đã triển khai của block và tuyến AGV. Dùng JSON để giữ cấu hình RFID, tuyến, vùng và ảnh nền.

### Navigation Graph và phiên bản

- Dùng **Đặt điểm** để tạo RFID, điểm chờ, trạm sạc, điểm lấy/giao hàng, máy, nút gọi, điểm chuyển làn hoặc giao điểm. Dùng **Tuyến AGV** / **Tuyến cong** để nối hai điểm, hoặc chọn hình CAD rồi dùng **Đổi CAD thành tuyến**. Các hình CAD khác tiếp tục là bản vẽ tham chiếu.
- Trong **Thuộc tính**, sửa mã RFID, hướng xe, tên và ghi chú, hoặc đặt hướng chạy, tốc độ tối đa (mm/s), chi phí và cờ cho phép của tuyến. Nút gọi lưu mã, điểm gọi, địa chỉ PLC dạng khai báo và ưu tiên. Vùng giao thông lưu đa giác, tuyến và số xe tối đa để dùng khi mở rộng bộ điều phối.
- Dùng **Kiểm tra graph** để tìm điểm rời, RFID trùng, tuyến lỗi hoặc điểm không tới được. Trong **Navigation Graph**, chọn cặp điểm và Dijkstra hoặc A* để xem đường, chiều dài và xe mô phỏng chạy theo tuyến.
- Kỹ sư hoặc quản trị nhà máy có thể sửa và công bố. Thay đổi tự lưu sau khoảng 1,7 giây hoặc lưu ngay bằng **Lưu nháp** hay `Ctrl+S`. Người xem và vận hành chỉ đọc bản công bố. Khi có xung đột, giữ phần đang chỉnh bằng xuất JSON rồi tải lại bản nháp chung. **Khôi phục** đưa bản lưu trữ vào nháp. Chọn **Công bố** để đưa bản nháp vào vận hành mô phỏng và lưu trữ bản công bố trước đó.

## Sử dụng

- **Tổng quan**, **Giám sát AGV** và **Bản đồ Realtime** hiển thị tổng số xe, trạng thái, pin, vị trí và kết nối WebSocket của nhà máy đang chọn.
- **Quản lý nhiệm vụ** có thể chọn xe hoặc để hệ thống chọn xe đủ pin theo chi phí tuyến. **Điều phối giao thông** hiển thị các nút mà xe đang chạy giữ chỗ và lý do nhiệm vụ đầu hàng đợi đang chờ. Giới hạn số xe theo vùng được lưu trong bản vẽ để dùng khi mở rộng điều phối.
- **Quản lý trạm sạc** tạo yêu cầu mô phỏng đến điểm dạng trạm sạc. Xe ở trạng thái sạc trong 15 giây rồi đạt pin 100%. **Lịch sử cảnh báo** hiển thị thời gian bắt đầu, kết thúc và xác nhận.
- **Quản lý nhà máy** có sẵn NM1, NM3, NM9, CN8 và ATI. Quản trị hệ thống có thể thêm nhà máy. Nhà máy mới có layout mẫu và có thể thêm xe từ **Kết nối PLC**.
- **Quản lý tài khoản** cấp các quyền sau cho từng nhà máy. API và WebSocket tra quyền hiện tại trong PostgreSQL. Thu hồi quyền truy cập sẽ đóng đăng ký WebSocket của nhà máy đó.

| Quyền | Phạm vi |
| --- | --- |
| Xem | Xem trạng thái, layout, nhiệm vụ, trạm sạc và lỗi |
| Thiết kế | Quyền xem, lưu nháp, công bố và khôi phục layout |
| Cấu hình thiết bị | Kết hợp với quyền Thiết kế để quản lý kết nối, tag, mẫu và chẩn đoán PLC tại nhà máy |
| Vận hành | Quyền xem, tạo/hủy nhiệm vụ chờ, yêu cầu sạc, xác nhận lỗi |
| Quản trị nhà máy | Các quyền trên, cấu hình AGV/PLC, cài đặt và quản lý người dùng cấp dưới tại nhà máy |
| Quản trị hệ thống | Tất cả nhà máy, thêm nhà máy và cấp hoặc thu hồi quyền quản trị theo nhà máy |

Quyền Thiết kế và Vận hành có thể cấp đồng thời. Tài khoản V0.1 có vai trò `engineer` được cấp cả hai quyền để giữ chức năng trước đây.

## Mitsubishi FX5U · chỉ đọc

### Thử với Mock PLC

Từ thư mục `server`, mở một cửa sổ PowerShell để chạy Mock trên loopback.

```powershell
node plc/mock.js
```

Ở cửa sổ server, cho phép đúng endpoint Mock rồi chạy AGV FMS.

```powershell
$env:PLC_ALLOWED_ENDPOINTS='127.0.0.1:15000'
npm start
```

1. Trong **Kết nối PLC**, chọn AGV và lưu `127.0.0.1`, cổng `15000`, định tuyến mặc định, chế độ **PLC chỉ đọc** và **Bật kết nối**.
2. Trong **Quản lý tag PLC**, tạo ít nhất một tag đang bật. Mock cung cấp `D9000` SOC, `D9001` RFID, `D9002` trạng thái, `D9003` mã lỗi, `D9004` heartbeat kiểu `UINT16` và `M10` dừng khẩn kiểu `BOOL`. Gán tín hiệu tương ứng trong Tag Manager. Có thể lưu các tag thành mẫu và áp dụng cho nhiều AGV.
3. Trên **Kết nối PLC**, chọn **Kiểm tra SLMP**. Sau khi xác nhận đọc thành công, mở **Cài đặt hệ thống** và chọn **PLC chỉ đọc** cho nhà máy để chạy polling. Tạo điểm RFID có mã `2` trong Layout Editor rồi công bố để xem Mock trên bản đồ.

### Cấu hình và phạm vi đọc

- Biến `PLC_ALLOWED_ENDPOINTS` dành cho quản trị máy chủ, dùng danh sách `IP:cổng` hoặc `CIDR:cổng` phân cách bằng dấu phẩy. Ví dụ `10.20.30.0/24:5000` và `[fd12:3456::/64]:5000`. Danh sách trống giữ toàn bộ endpoint PLC ngoài phạm vi truy cập. Hiệu lực áp dụng cho polling và nút kiểm tra, kể cả cấu hình chuyển từ phiên bản cũ.
- SLMP dùng TCP Binary 3E, lệnh đọc `0401` với subcommand `0000` cho Word và `0001` cho Bit. Driver hỗ trợ D, M, R, SD, SM, X, Y, W và B trong phạm vi CPU được cấu hình. X/Y nhập theo bát phân và B/W theo thập lục phân. `D100.3` đọc bit 3 của Word theo chỉ số thập phân 0–15. Thiết bị từ xa kiểm tra vùng thanh ghi có thực và báo end code. [Tài liệu SLMP của Mitsubishi Electric](https://dl.mitsubishielectric.com/dl/fa/document/manual/plcf/jy997d56001/jy997d56001k.pdf)
- Các nhóm mặc định đọc RFID/trạng thái/lỗi 200 ms, motor/PID 500 ms, điện áp/dòng 1.000 ms, SOC 2.000 ms và cấu hình 5.000 ms. Có thể chỉnh trên tag. Chu kỳ tối thiểu trên kết nối áp dụng cho mọi tag của AGV.
- Chỉ khi cả nhà máy và kết nối ở **PLC chỉ đọc**, kết nối được bật, có tag và endpoint nằm trong danh sách cho phép thì polling mới mở TCP. Giá trị mặc định của `PLC_MAX_CONNECTIONS` và `PLC_MAX_REQUESTS` lần lượt là 32 và 8. Kiểm tra thủ công dùng cùng giới hạn chung và chỉ đọc một tag thuộc cấu hình đã lưu.
- **Giám sát Realtime** và **Chi tiết AGV** dùng cache WebSocket theo nhà máy. Tag có giá trị, timestamp và chất lượng GOOD, STALE hoặc BAD. Bản đồ giữ vị trí RFID cuối xác nhận, đánh dấu RFID lạ và thể hiện hướng hoặc đích khi có dữ liệu. Để tô tuyến xác nhận, gán **Mã tuyến PLC** trong thuộc tính tuyến CAD và ánh xạ tín hiệu **Mã tuyến xác nhận**. Cấu hình di trú có thể nhận quy ước cũ `P<số RFID>`. Kết nối mới dùng mã RFID khai báo trên layout công bố.
- **Xu hướng lịch sử** đọc các mẫu GOOD đã lấy xuống theo `PLC_HISTORY_INTERVAL_MS` (mặc định 15.000 ms). `PLC_HISTORY_RETENTION_DAYS` (mặc định 30) áp dụng cho mẫu, sự kiện truyền thông và cảnh báo đã kết thúc. Cảnh báo đang mở được giữ lại. Dữ liệu polling tốc độ cao ở trong bộ nhớ.
- Website phục vụ giám sát. Mạch an toàn và chức năng dừng khẩn do PLC và thiết bị an toàn chuyên dụng đảm nhiệm. Chế độ PLC chỉ đọc phát yêu cầu đọc và vô hiệu hóa điều phối tác vụ tại nhà máy.

## Kiểm thử

```powershell
Set-Location D:\Projects\AGV-FMS\agv-fms\server
npm test
$env:RUN_INTEGRATION = '1'
node --env-file=.env --test
Remove-Item Env:RUN_INTEGRATION
```

Kiểm thử tích hợp dùng schema PostgreSQL độc lập và Mock FX5U trên loopback. Các bài kiểm tra bao gồm migration, phân quyền API/WebSocket, bản nháp CAD, Simulation, Word/Bit, phân mảnh TCP, end code, timeout, reconnect, nhiều PLC mất kết nối, RFID lạ, chống lặp cảnh báo, lịch sử và xác nhận. Tài khoản PostgreSQL cần quyền tạo schema.
