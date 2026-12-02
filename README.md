# AGV FMS V0.4.1

Ứng dụng SCADA tiếng Việt cho đội xe AGV theo nhà máy. Node.js phục vụ cả Frontend, API và WebSocket. PostgreSQL giữ layout, RFID UINT32, phiên bản tuyến, telemetry và lịch sử. Mitsubishi FX5U là bộ điều khiển. Website đọc SLMP, thiết kế và duyệt cấu hình trên server. [Lịch sử thay đổi](CHANGELOG.md)

## Cài đặt và chạy trên Windows

1. Cài Node.js 22 trở lên và PostgreSQL Windows cùng phiên bản chính với nguồn hoặc mới hơn. Database nguồn dùng PostgreSQL 16. Dùng trình cài EDB với tài khoản quản trị Windows để tạo Windows Service. Chọn cổng 5433 nếu cổng 5432 đang do bản cũ sử dụng. Đặt mật khẩu riêng trong trình cài. [Trình cài Windows chính thức](https://www.postgresql.org/download/windows/)
2. Dùng `psql -h localhost -p 5433 -U postgres` để tạo role và database khi cài lần đầu. Các lệnh dưới đây nhập mật khẩu tương tác. Khi di trú, database đích cần trống để restore.

```sql
CREATE ROLE agv LOGIN;
\password agv
CREATE DATABASE agv OWNER agv;
```

3. Với cài mới, sao chép `.env.example` thành `.env` nếu chưa có cấu hình. Đặt `DATABASE_URL`, `JWT_SECRET` dài ít nhất 32 ký tự và `ADMIN_PASSWORD` dài ít nhất 12 ký tự. URL-encode ký tự đặc biệt trong mật khẩu. Khi nâng cấp, giữ nguyên các khóa đang dùng và đặt riêng `DATABASE_URL` mới trong `.env.local` nếu cần. Thứ tự ưu tiên là biến môi trường hiện có, `.env.local`, `.env`, rồi `server/.env`.
4. Ở thư mục chứa `package.json` gốc, chạy các lệnh dưới đây. Ứng dụng tự kiểm tra PostgreSQL và chạy migration trước khi lắng nghe HTTP. Mở [localhost:3000](http://localhost:3000).

```powershell
npm install
npm run dev
```

`npm run dev` dùng Node.js Watch để khởi động lại Backend. Frontend tự tải lại qua SSE khi tệp thay đổi. WebSocket tự kết nối lại. `npm run start` chạy bình thường. VS Code có cấu hình **AGV FMS · Debug** cho breakpoint và các task dev, test, kiểm tra PostgreSQL và migration.

| Lệnh | Tác dụng |
| --- | --- |
| `npm run build`, `npm run lint` | Kiểm tra cú pháp JavaScript. Frontend dùng ES module, không cần bundler |
| `npm test` | Unit test. Đặt `RUN_INTEGRATION=1` để chạy thêm PostgreSQL và Mock PLC |
| `npm run db:check` | Phiên bản server, cổng, số bản ghi và mã kiểm tra layout |
| `npm run db:init`, `npm run db:migrate`, `npm run db:seed` | Chạy schema và seed mặc định. `db:init` có thể tạo database khi cung cấp `DATABASE_ADMIN_URL` cùng máy chủ và role ứng dụng đã tồn tại |
| `npm run db:backup -- <tệp.dump>` | Tạo archive PostgreSQL và kiểm tra đọc archive |
| `npm run db:restore -- <tệp.dump>` | Restore trong một giao dịch vào database đích trống |
| `powershell -NoProfile -File scripts/check-environment.ps1 -CheckDatabase` | Kiểm tra Node, npm, Windows Service, cổng và database |

Nếu các công cụ PostgreSQL không có trong PATH, đặt `PG_BIN` trỏ đến thư mục `bin` của PostgreSQL Windows. Dừng ứng dụng trước khi chạy migration thủ công trên cùng schema.

### Máy đã nghiệm thu

Database native hiện được lưu trong `%LOCALAPPDATA%\AGV-FMS\postgresql-16` và lắng nghe loopback cổng 5433. `.env.local` trỏ đến database này. Nếu tiến trình native đã dừng sau khi khởi động Windows, chạy:

```powershell
$agvPg = Join-Path $env:LOCALAPPDATA 'AGV-FMS/postgresql-16'
& (Join-Path $agvPg 'pgsql/bin/pg_ctl.exe') -D (Join-Path $agvPg 'data') -l (Join-Path $agvPg 'postgres.log') -o '-p 5433 -h 127.0.0.1' -w start
npm run dev
```

Việc đăng ký Windows Service cần tài khoản quản trị. Có thể cài service trên một cổng trống, chuyển database qua `db:backup` và `db:restore` rồi cập nhật `.env.local` sau khi đối chiếu lại. [Tài liệu Windows Service của PostgreSQL](https://www.postgresql.org/docs/16/app-pg-ctl.html)

## Di trú từ Docker

Docker chỉ xuất hiện trong bước xuất dữ liệu từ hệ thống cũ. Các lệnh cài đặt, khởi động, kiểm thử và vận hành mới ở trên dùng PostgreSQL Native.

1. Kiểm tra phiên bản nguồn và chụp baseline bằng `npm run db:check` khi `DATABASE_URL` còn trỏ nguồn.
2. Xuất bản dump nguồn và kiểm tra TOC. Nếu cần khớp chính xác mọi cập nhật, dừng tiến trình ứng dụng cũ trước khi tạo bản dump cuối.

```powershell
docker exec agv-fms-db-1 psql -U agv -d agv -At -c "SHOW server_version"
docker exec agv-fms-db-1 pg_dump -U agv -d agv -Fc -f /tmp/agv-before-v041.dump
docker exec agv-fms-db-1 pg_restore --list /tmp/agv-before-v041.dump
docker cp agv-fms-db-1:/tmp/agv-before-v041.dump .\agv-before-v041.dump
```

3. Tạo database đích trống trong PostgreSQL Windows. Đặt `DATABASE_URL` đích trong `.env.local`. Chạy `npm run db:restore -- .\agv-before-v041.dump` rồi `npm run db:check`. So sánh số bản ghi và `layoutHash` với nguồn trước khi chạy migration.
4. Chạy `npm run db:migrate`, kiểm thử rồi khởi động với `npm run dev`. Kiểm tra đăng nhập, layout công bố và nháp, nhóm nhà máy, WebSocket, RFID, tuyến và Simulation. Giữ container và volume nguồn để đối chiếu hoặc rollback. Chỉ dừng nguồn sau khi ứng dụng đích đã qua kiểm tra.

Migration giữ dữ liệu V0.4 và bổ sung các bảng RFID, nhóm tuyến, bước, phiên bản, mapping, nhật ký và bảo trì. Mỗi nhà máy có 78 tuyến và 14 Action mặc định. Seed hỗ trợ nhà máy mới và giữ dữ liệu người dùng.

## RFID và Lập trình tuyến

- **Danh mục RFID** lưu số thẻ và UID độc lập. UID nhận Decimal hoặc HEX từ 0 đến 4294967295. Kéo thẻ trên mặt bằng để đổi tọa độ rồi lưu. Có thể tìm kiếm, phóng đến thẻ, bật tên/số/UID và nhập/xuất CSV/JSON. **Đưa vào nháp CAD** đưa thẻ vào bản nháp chung để kỹ sư nối Navigation Graph và công bố.
- **Lập trình tuyến** có Route 01–60, Back 01–03, Wait 01–06, Charging 01–03 và Out 01–06. Chọn thẻ trên mặt bằng, gán Action cho từng bước, chèn, kéo đổi thứ tự hoặc sao chép. Một UID có thể lặp hoặc dùng Action khác trong cùng tuyến và giữa các tuyến. Có thể xem so sánh, mô phỏng hình học và khôi phục lịch sử. Khi layout đã đổi, chọn **Dùng layout hiện tại** và kiểm tra lại.
- **PLC Mapping** mặc định chỉ gán D20 cho Route 01–60. Kỹ sư xác nhận thứ tự word, Action UINT16/UINT32, xử lý bước trống và cơ chế kết thúc. Thanh ghi chọn Back/Wait/Charging/Out và mã nhóm đang thực hiện được để trống ban đầu. Tuyến có lỗi nghiêm trọng lưu được nháp nếu cấu trúc các bước hợp lệ, còn Publish yêu cầu graph và mapping hợp lệ cùng quyền **Duyệt tuyến**.
- **PLC Preview** hiển thị cả 24 vị trí. RFID dùng D1002–D1049. Action bắt đầu D1052, bước cách hai word. D1050/D1051 và word lẻ của Action UINT16 được bảo toàn. Có thể xuất JSON, CSV và bản soạn MOV/DMOV dạng hex. Đọc đối chiếu chỉ đọc hai vùng đã xác định từ AGV đủ mới và được cấu hình.
- **Mock Transfer** chạy trong bộ nhớ của server khi nhà máy ở Simulation. Mock chỉ commit sau handshake và readback khớp. Kịch bản xe bận, chưa sẵn sàng, stale, mất kết nối, timeout và readback sai giữ nguyên bản đã commit. Publish chỉ lưu phiên bản trên server. Driver SLMP thực tế chỉ phát lệnh đọc.
- **Giám sát tuyến** tách D20 đã chọn khỏi nhóm và tuyến đang chạy. Ánh xạ thêm tín hiệu nhóm, số tuyến, bước và Action theo chương trình đã xác nhận để hiển thị trạng thái thực. Khi UID lặp, cần chỉ số bước xác nhận từ PLC. Khi suy ra được vị trí từ một UID duy nhất, giao diện đánh dấu ước tính. RFID nhận từ PLC được lưu như quan sát, tiến độ hiển thị vị trí trong tuyến.
- Địa chỉ RFID hiện tại trên FX5U được cấu hình qua Tag Manager. D100–D101 là địa chỉ đề xuất cần đối chiếu trên chương trình PLC cùng thứ tự word. Giữ quyền điều khiển cục bộ tại PLC và HMI Weintek khi website dừng hoặc mạng Mesh gián đoạn.
- **Báo cáo KPI** hiển thị AGV kết nối, tag GOOD, cảnh báo và mất phản hồi trong 24 giờ, cùng bảo trì đến hạn. **Bảo trì** hỗ trợ lịch cấp nhà máy hoặc AGV và ghi nhận người hoàn tất.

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

Từ thư mục gốc ở cửa sổ khác, bật đọc SLMP và cho phép đúng endpoint Mock.

```powershell
$env:PLC_MODE='read-only'
$env:PLC_ALLOWED_ENDPOINTS='127.0.0.1:15000'
npm run dev
```

1. Trong **Kết nối PLC**, chọn AGV và lưu `127.0.0.1`, cổng `15000`, định tuyến mặc định, chế độ **PLC chỉ đọc** và **Bật kết nối**.
2. Trong **Quản lý tag PLC**, tạo ít nhất một tag đang bật. Mock cung cấp `D9000` SOC, `D9002` trạng thái, `D9003` mã lỗi và `D9004` heartbeat kiểu `UINT16`, `D9010–D9011` RFID kiểu `UINT32` Low Word First, cùng `M10` dừng khẩn kiểu `BOOL`. Gán tín hiệu tương ứng trong Tag Manager. Có thể lưu các tag thành mẫu và áp dụng cho nhiều AGV.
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
Set-Location D:\Projects\AGV-FMS\agv-fms
npm test
$env:RUN_INTEGRATION = '1'
npm test
Remove-Item Env:RUN_INTEGRATION
```

Kiểm thử tích hợp dùng schema PostgreSQL độc lập và Mock FX5U trên loopback. Các bài V0.4.1 kiểm tra giới hạn UINT32, graph có hướng, Publish, địa chỉ được bảo vệ, Mock Transfer, sự cố mất kết nối, mismatch, bảo trì và phân quyền. Các bài kiểm tra bao gồm migration, phân quyền API/WebSocket, bản nháp CAD, Simulation, Word/Bit, phân mảnh TCP, end code, timeout, reconnect, nhiều PLC mất kết nối, RFID lạ, chống lặp cảnh báo, lịch sử và xác nhận. Tài khoản PostgreSQL cần quyền tạo schema.
