# AGV FMS V0.4.4

Ứng dụng SCADA tiếng Việt cho đội xe AGV theo nhà máy. Node.js phục vụ cả Frontend, API và WebSocket. PostgreSQL giữ layout, RFID UINT32, phiên bản tuyến, telemetry và lịch sử. Mitsubishi FX5U là bộ điều khiển. Website đọc SLMP, thiết kế và duyệt cấu hình trên server. [Lịch sử thay đổi](CHANGELOG.md)

## Cài đặt và chạy trên Windows

1. Clone repository và mở thư mục gốc chứa `package.json`. Thay `URL_GIT_CUA_DU_AN` bằng URL clone của repository.

```powershell
git clone "URL_GIT_CUA_DU_AN" agv-fms
Set-Location agv-fms
```

2. Cài Node.js 22.13 trở lên và PostgreSQL Native trên Windows. Với dữ liệu V0.4.1 hiện có, dùng PostgreSQL 16 hoặc mới hơn. Dùng trình cài EDB với quyền quản trị để tạo Windows Service. Có thể chọn cổng 5433 như trong tệp mẫu, hoặc chọn cổng đang dùng rồi cập nhật `DATABASE_URL`. [Trình cài Windows chính thức](https://www.postgresql.org/download/windows/)
3. Đăng nhập `psql -h localhost -p 5433 -U postgres`, dùng cổng đã chọn, rồi tạo role và database. Lệnh `\password` yêu cầu nhập mật khẩu riêng.

```sql
CREATE ROLE agv LOGIN;
\password agv
CREATE DATABASE agv OWNER agv;
```

4. Tạo `.env` ở thư mục gốc và sửa trực tiếp trong trình soạn thảo.

```powershell
if (!(Test-Path .env)) { Copy-Item .env.example .env }
node -e "console.log(require('node:crypto').randomBytes(48).toString('hex'))"
```

   - Đặt `DATABASE_URL` theo role, cổng và database đã tạo. URL-encode các ký tự đặc biệt trong mật khẩu.
   - Sao chép chuỗi ngẫu nhiên làm `JWT_SECRET`. Chọn `ADMIN_PASSWORD` riêng dài ít nhất 12 ký tự cho tài khoản `admin` khi khởi tạo lần đầu.
   - AGV mới mặc định mô phỏng cho tới khi lưu chế độ PLC thật trên Website. Giới hạn đọc và lịch sử PLC, giới hạn WebSocket, logging và tùy chọn kiểm thử đều được chú thích trong `.env.example`.

5. Cài dependencies, kiểm tra cấu hình và khởi động. Ứng dụng kiểm tra PostgreSQL và chạy migration trước khi lắng nghe HTTP. Mở [localhost:3000](http://localhost:3000).

```powershell
npm ci
npm run env:check
npm run dev
```

`npm run dev` theo dõi mã Backend và mô-đun dùng chung. Launcher yêu cầu phiên cũ dừng rồi chờ tiến trình cũ thoát trước khi khởi động phiên mới. Frontend tự tải lại qua SSE khi tệp thay đổi. WebSocket tự kết nối lại. `npm run start` chạy bình thường. VS Code có cấu hình **AGV FMS · Debug** cho breakpoint và các task dev, test, kiểm tra PostgreSQL và migration.

### Truy cập từ mạng LAN

Trong `.env` tại thư mục gốc, đặt `HOST=0.0.0.0` và `PORT=3000`, sau đó khởi động lại bằng `npm start` hoặc `npm run dev`. Dùng `http://localhost:3000` trên máy chủ hoặc `http://<IP-LAN-của-máy-chủ>:3000` trên máy trong mạng nội bộ. API và WebSocket dùng cùng địa chỉ Website và giữ nguyên quyền tài khoản.

Nếu tường lửa chặn truy cập, cho phép TCP cổng 3000 từ mạng nội bộ trên profile của card mạng. PostgreSQL và PLC tiếp tục kết nối từ backend theo cấu hình riêng.

### Nguồn cấu hình

- Biến môi trường của tiến trình được ưu tiên hơn `.env` gốc. Khi chưa có `.env`, bộ nạp hỗ trợ cấu hình cũ theo thứ tự `.env.local` rồi `server/.env`. Với máy đang dùng cấu hình cũ, chạy `npm run env:check -- --migrate` để tạo `.env` một lần từ các giá trị đang dùng. Lệnh từ chối ghi khi `.env` đã tồn tại. Khởi động lại `npm run dev` sau khi sửa cấu hình.
- Frontend lấy địa chỉ HTTP và WebSocket từ địa chỉ trang hiện tại. Cấu hình PLC của từng AGV nằm trong PostgreSQL. `PLC_ALLOWED_ENDPOINTS` giữ cấu hình cấp máy chủ cũ. `PLC_ENROLLMENT_NETWORKS` là ranh giới IP/CIDR và cổng cho Admin cấp quyền trong PostgreSQL.
- `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD`, `PGCONNECT_TIMEOUT` và `PGSSLMODE` do script database tạo cho tiến trình công cụ PostgreSQL. `ProgramFiles` và `LOCALAPPDATA` là biến của Windows. `POSTGRES_PASSWORD` chỉ được tham chiếu trong `compose.yaml` dành cho môi trường cũ.
- Git bỏ qua các tệp cấu hình thật. Dùng `.env.example` để chia sẻ danh mục và giá trị mẫu.

| Lệnh | Tác dụng |
| --- | --- |
| `npm run env:check` | Đối chiếu danh mục của `.env`, `.env.example` và mã nguồn, rồi xác thực cấu hình |
| `npm run build`, `npm run lint` | Kiểm tra cú pháp JavaScript. Frontend dùng ES module, không cần bundler |
| `npm test` | Unit test. Đặt `RUN_INTEGRATION=1` để chạy thêm PostgreSQL và Mock PLC |
| `npm run db:check` | Phiên bản server, cổng, số bản ghi và mã kiểm tra layout |
| `npm run db:init`, `npm run db:migrate`, `npm run db:seed` | Chạy schema và seed mặc định. `db:init` có thể tạo database khi cung cấp `DATABASE_ADMIN_URL` cùng máy chủ và role ứng dụng đã tồn tại |
| `npm run db:backup -- <tệp.dump>` | Tạo archive PostgreSQL và kiểm tra đọc archive |
| `npm run db:restore -- <tệp.dump>` | Restore trong một giao dịch vào database đích trống |
| `powershell -NoProfile -File scripts/check-environment.ps1 -CheckDatabase` | Kiểm tra Node, npm, Windows Service, cổng và database |

Khi Website đang chạy, lệnh khởi động thứ hai hiển thị PID và địa chỉ của phiên hiện tại.

Nếu các công cụ PostgreSQL không có trong PATH, đặt `PG_BIN` trỏ đến thư mục `bin` của PostgreSQL Windows. Dừng ứng dụng trước khi chạy migration thủ công trên cùng schema.

### Máy đã nghiệm thu

Database native trên máy triển khai hiện tại được lưu trong `%LOCALAPPDATA%\AGV-FMS\postgresql-16` và lắng nghe loopback cổng 5433. `.env` gốc trỏ đến database này. Nếu tiến trình native đã dừng sau khi khởi động Windows, chạy:

```powershell
$agvPg = Join-Path $env:LOCALAPPDATA 'AGV-FMS/postgresql-16'
& (Join-Path $agvPg 'pgsql/bin/pg_ctl.exe') -D (Join-Path $agvPg 'data') -l (Join-Path $agvPg 'postgres.log') -o '-p 5433 -h 127.0.0.1' -w start
npm run dev
```

Việc đăng ký Windows Service cần tài khoản quản trị. Có thể cài service trên một cổng trống, chuyển database qua `db:backup` và `db:restore` rồi cập nhật `.env` sau khi đối chiếu lại. [Tài liệu Windows Service của PostgreSQL](https://www.postgresql.org/docs/16/app-pg-ctl.html)

## Khôi phục bản sao PostgreSQL

1. Tạo database đích trống trong PostgreSQL Windows. Đặt `DATABASE_URL` của database đích trong `.env` gốc.
2. Với bản dump định dạng archive, chạy `npm run db:restore -- .\agv-before-v041.dump` rồi `npm run db:check`. Đối chiếu số bản ghi và `layoutHash` với dữ liệu nguồn.
3. Chạy `npm run db:migrate` rồi khởi động với `npm run dev`. Kiểm tra đăng nhập, layout đã công bố và nháp, WebSocket, RFID, tuyến và Simulation.

Migration giữ dữ liệu V0.4 và bổ sung các bảng RFID, nhóm tuyến, bước, phiên bản, mapping, nhật ký và bảo trì. Mỗi nhà máy có 78 tuyến và 14 Action mặc định. Seed hỗ trợ nhà máy mới và giữ dữ liệu người dùng.

## RFID và Lập trình tuyến

### Layout Designer và RFID

1. Chọn layer đường AGV rồi nhập `L` và điểm đầu. Dùng `@20,0`, `@10<90` hoặc chọn hướng bằng phím mũi tên rồi nhập `0.25m`. Enter xác nhận một đoạn và tiếp tục từ điểm cuối. F8 bật/tắt ORTHO, ESC kết thúc. Tọa độ lệnh theo mét, X sang phải và Y hướng lên. Có thể nhập chiều dài với hậu tố `mm`. Layout cũ giữ nguyên đơn vị lưu trữ cho tới khi công bố bản đổi đơn vị.
2. Dùng `A` với ba điểm hoặc chọn điểm đầu và nhập bán kính/góc như `1.5m;90`. Dùng `F` để bo góc, `DIM` để ghi kích thước hoặc **Đo khoảng cách** để đo hai điểm. Sửa chiều dài đường thẳng ở bảng thuộc tính. F3, F7, F8, F9 điều khiển Object Snap, Grid, ORTHO và Grid Snap.
3. Nhập `R` hoặc chọn **Thêm RFID** rồi đặt điểm dọc line. Tên mặc định tăng theo số thẻ (`R1`, `R2`, …). Trong **Quản lý RFID**, bấm hoặc chạm thẻ để xem UID DEC/HEX, nhập tọa độ theo mét, kéo thả hoặc xem các tuyến đang dùng thẻ. **Lưu RFID** ghi trực tiếp vào PostgreSQL và đóng bảng chỉnh sửa. Khi UID đổi, các bước trong bản chỉnh sửa tuyến cập nhật theo ID thẻ và được kiểm tra lại. Dữ liệu của phiên bản tuyến đang dùng chỉ thay đổi sau khi lưu tuyến hợp lệ. Xóa thẻ giữ các bước và lịch sử tuyến để kiểm tra lại. RFID dùng cùng ký hiệu trên các bản đồ. Action Code được đặt theo từng bước tuyến.
4. Trong **Lập trình tuyến đường**, bấm thẻ để xem mọi lần xuất hiện và sửa Action, sao chép, xóa, thêm cuối hoặc chèn trước/sau bước chọn. Bảng nổi và bảng dưới cùng sửa một bản tuyến tối đa 24 bước. **Lưu tuyến** kiểm tra UID, Action và mapping, lưu lịch sử và đưa phiên bản dữ liệu hợp lệ vào sử dụng. Khi dữ liệu PLC có lỗi, phiên bản hợp lệ trước đó vẫn được giữ. Cảnh báo hình học hướng dẫn xác nhận nhánh và đường đi trước khi vận hành AGV.
5. **Bản vẽ PDF/DXF đã lưu** cho phép xem và tải tệp V0.4.2 theo quyền nhà máy. Dữ liệu cũ vẫn ở PostgreSQL. V0.4.4 hỗ trợ nhập ảnh nền SVG/PNG/JPG/WebP và xuất DXF.

### Kết nối và giám sát theo AGV

1. Mở **Kết nối PLC**, chọn AGV và chọn **Simulation**, **Real Read Only** hoặc **Real Read/Write**. Các AGV có thể dùng chế độ khác nhau trong cùng nhà máy.
2. Với PLC thật, nhập IPv4 riêng nội bộ, cổng TCP, thông số định tuyến SLMP và timeout. Mạng máy chủ cần có routing tới PLC. Lưu kết nối, thử TCP và SLMP, rồi chọn **Kết nối**. Mặc định polling bắt đầu ở 1.000 ms. Chỉ giảm chu kỳ sau khi theo dõi tải. Khi mất phản hồi, xe giữ nguồn PLC và hiển thị Offline hoặc Stale.
3. Mỗi AGV mới có sẵn **Battery** `D34 UINT16`, **AGV_Status** `D38 UINT16`, **Current_RFID** `D100 UINT32` và **Route_ID** `D20 UINT16`. Sửa địa chỉ từng AGV trong **Quản lý tag PLC**. Current_RFID mặc định dùng Low Word First và đọc `D100` cùng `D101` từ một tag. UID hiển thị dạng thập phân và đối chiếu trực tiếp với danh sách RFID trên bản đồ. Các tag hiện có được giữ và bổ sung tín hiệu còn thiếu một lần khi nâng cấp.
4. Dùng **Chẩn đoán truyền thông** để xem TCP, phản hồi SLMP, độ trễ, End Code, số đọc/ghi và kết nối lại. Chạy Website trên loopback hoặc địa chỉ riêng của máy chủ và giới hạn truy cập bằng mạng nội bộ.

### Cài đặt trạng thái AGV

Bảng mặc định D38 UINT16 gồm mã 0–9. Quản trị viên có thể chỉnh mã, tên, màu, biểu tượng, nhóm Dashboard và bật hoặc tắt mỗi dòng. Phạm vi ưu tiên lần lượt là AGV, nhà máy và toàn hệ thống. Quản trị hệ thống có thể áp dụng bảng chung cho tất cả AGV và bỏ các cấu hình riêng. Các thay đổi có hiệu lực ngay trên Dashboard, bản đồ và trang giám sát.

Mã PLC ngoài bảng hoặc đang tắt hiển thị **Trạng thái chưa định nghĩa** kèm giá trị thực tế. Mất kết nối được hiển thị riêng. Trang này lưu lịch sử thay đổi mã và nhật ký chỉnh sửa bảng, đồng thời chỉ diễn giải giá trị PLC đọc được.

### Tự động cấp tuyến theo D20

1. **Điền cấu hình đề xuất** điền các trường Mapping còn trống với Low Word First, Action UINT32 và giá trị 0 cho bước trống. Đối chiếu cấu hình với PLC thử, điều chỉnh và xác nhận quy ước kết thúc trước khi bấm **Lưu Mapping**. Mapping đã lưu dùng lại cho các lần **Lưu tuyến** cho các Route 01–60 cần dùng. Với tuyến dưới 24 bước, cấu hình giá trị lấp đầy cho cả RFID và Action để ghi đè dữ liệu cũ ở cuối mảng. Sau khi đổi Layout hoặc Mapping, kiểm tra và lưu lại tuyến.
2. Trong **Kết nối PLC**, chọn **Real Read/Write** và khai báo vùng ghi đã được xác nhận cho AGV. Điền bốn địa chỉ bit M khác nhau đã xác nhận. Backend nhận D20 qua polling ngay khi AGV kết nối Real Read/Write. PLC sở hữu Request. Backend chỉ ghi Busy, Done và Error. Các tín hiệu dùng mức 1 để báo hiệu. Vùng ghi cần chứa các bit đầu ra handshake và các word thực tế sẽ được tải.
3. PLC đưa Busy, Done và Error về 0 rồi giữ D20 và Request ổn định trong một yêu cầu. PLC ngừng sử dụng vùng dữ liệu cũ trước khi gửi yêu cầu mới, đợi chu kỳ Busy và chỉ sử dụng tuyến khi nhận Done mới sau khi Busy về 0. Khi Error hoặc mất truyền thông, bỏ qua vùng dữ liệu và kiểm tra trước khi gửi yêu cầu mới.
4. Backend chạy ngay cả khi đóng trình duyệt. D20 = 1–60 chọn phiên bản hợp lệ đã lưu của nhà máy tương ứng. Khi backend khởi động, kết nối lại hoặc tuyến hợp lệ được lưu trong lúc D20 giữ nguyên, hệ thống đối chiếu word PLC với phiên bản đang dùng, kể cả khi D20 đang khác 0. Dữ liệu đã khớp được giữ nguyên. Yêu cầu mới vẫn có thể được xác nhận bằng handshake hợp lệ. Khi phiên bản thay đổi mà D20 giữ nguyên, PLC cần bật Request và hạ Busy, Done, Error để xác nhận vùng nhận đã sẵn sàng. D20 = 0 hoặc đổi sang số khác cho phép chu kỳ mới. Một lần ghi lỗi chỉ được thử lại khi PLC gửi yêu cầu mới, hoặc khi có phiên bản hợp lệ mới cho D20 hiện tại và PLC xác nhận vùng nhận đã sẵn sàng. Backend chỉ đọc D20.
5. Tùy chọn **PLC bàn thử độc lập** chỉ dành cho thiết bị đã xác nhận không nối cơ cấu chuyển động và không sử dụng dữ liệu tuyến để điều khiển thiết bị. Nếu bàn thử chưa có handshake, để trống cả bốn tín hiệu và cấp đủ hai vùng ghi D1002–D1049 và D1052–D1099. Kết nối cần quyền ghi, mapping đã xác nhận, D20 ổn định và đọc lại khớp. Khi đưa vào nhà máy, tắt tùy chọn bàn thử, xác nhận đường đi và cấu hình đầy đủ handshake.
6. Mở **Cấp tuyến tự động** để xem IP nội bộ, trạng thái, lỗi dữ liệu hoặc mapping cụ thể, kết quả đọc lại và lịch sử. Backend báo thành công sau khi so sánh toàn bộ word dự kiến. Với kết nối có handshake, bước cuối gửi tín hiệu Done. Bảng truyền hiển thị chế độ, số word đã ghi, End Code và kết quả đọc lại. D20, vùng tuyến và tín hiệu handshake được dành cho backend khi kết nối đã cấu hình handshake tự cấp tuyến. PLC Preview vẫn dùng để đọc kiểm tra.

### PLC Monitor và đồng bộ tuyến

- Trong **PLC Monitor**, chọn AGV, địa chỉ đầu, kiểu dữ liệu, Word Order cho kiểu 32 bit và số giá trị. Có thể đọc một lần hoặc theo chu kỳ 1 giây, xem Decimal và HEX theo word PLC, rồi dừng đọc. X/Y chỉ dùng để giám sát.
- Để ghi, chọn **Real Read/Write** và khai báo các vùng nhớ đã được xác nhận ngay trong cấu hình AGV. Cú pháp ví dụ `D200-D220,R100,M50`. Quyền ghi PLC theo nhà máy và xác nhận thao tác áp dụng cho cả Monitor, Tag và tuyến. Ghi trên Tag dùng giá trị PLC thô.
- Xác nhận Word Order, kiểu Action UINT16 hoặc UINT32 và quy tắc ô trống trong PLC Mapping. Mở **PLC Read/Write**, chọn tuyến và bấm **Xem trước / đọc đối chiếu**. Sau khi xem địa chỉ, chọn AGV thật và xác nhận **Ghi tuyến và đọc lại**. Nếu AGV được cấu hình tín hiệu sẵn sàng D/R/M, hệ thống đọc và kiểm tra giá trị đó trước khi gửi lệnh ghi tuyến. Kết quả và readback được lưu vào lịch sử.
- RFID dùng D1002–D1049, Action bắt đầu tại D1052, bước cách hai word. Hệ thống giữ D1050/D1051, word lẻ khi Action là UINT16 và các ô trống đặt Preserve. D20 chỉ được ghi riêng với UINT16 từ 1 đến 60, khi vùng ghi của AGV bao gồm D20.
- Để **Tải từ PLC vào bản nháp**, đọc đối chiếu từ AGV, nhập số bước và xác nhận. Hệ thống đọc lại lần nữa để phát hiện thay đổi, xác thực UID/Action và lưu bản nháp có phiên bản. Khi lệnh ghi gián đoạn, kiểm tra lịch sử và đọc đối chiếu trước khi quyết định ghi lại.
- **Bảng lập trình** giữ tối đa 24 RFID cho mỗi tuyến. Các đoạn LINE, POLYLINE và ARC được kiểm tra theo hình học. Với nhiều lựa chọn, bước cần chỉ định nhánh. Mock Transfer chỉ mô phỏng trong bộ nhớ khi người dùng chủ động chọn.

## Khởi động lại trên Windows

- `npm start` chạy website. `npm run dev` theo dõi mã nguồn và chờ tiến trình backend cũ thoát trước khi chạy lại.
- Nếu schema đang phục vụ bởi một phiên AGV FMS, lệnh khởi động lần hai in PID Node.js, địa chỉ website và PID PostgreSQL của phiên đó, rồi kết thúc. Có thể mở ngay URL được báo.
- Để đổi từ `start` sang `dev`, nhấn Ctrl+C tại terminal đang chạy và chờ lệnh kết thúc. Backend dừng HTTP, WebSocket và PLC, đóng pool PostgreSQL, rồi mở khóa bằng đúng phiên đã giữ khóa. Watch mode dùng cùng trình tự.
- `npm run db:migrate` dùng cùng khóa để tránh chạy cùng lúc với backend. Dừng website trước khi chạy migration thủ công, sau đó dùng lại `npm start` hoặc `npm run dev`. Nếu một migration đã khởi động trước, server chờ khóa tối đa 10 giây và in PID PostgreSQL nếu cần chẩn đoán tiếp.

## Thiết kế CAD

1. Chọn nhà máy rồi mở **Thiết kế Layout**. Dùng **Toàn màn hình** hoặc `Ctrl+0` để mở workspace CAD. Giữ chuột giữa để pan, dùng con lăn để zoom. **Vừa khung** hoặc `ZE` đặt lại khung theo bản vẽ.
2. Dùng Ribbon, toolbar hoặc Command Line. Nhập `120,30` cho tọa độ tuyệt đối, `@20,-10` cho độ dời và `@120<45` cho chiều dài và góc. Với lệnh có hướng, có thể nhập chiều dài theo hướng con trỏ. Trục Y CAD hướng lên trên.
3. Kéo vùng từ trái sang phải để chọn các hình nằm trọn trong vùng. Kéo từ phải sang trái để chọn cả hình cắt qua biên. Dùng `Shift` để thêm/bớt lựa chọn. Kéo trực tiếp các hình CAD đã chọn. Dùng `Ctrl+Z` và `Ctrl+Y` để hoàn tác hoặc làm lại.
4. `F7` bật/tắt lưới, `F8` bật/tắt Ortho, `F9` bật/tắt bắt lưới, `F3` bật/tắt Osnap. Chọn riêng Endpoint, Midpoint, Center, Intersection và Nearest trong **Thuộc tính**.
5. **Layer Manager** hỗ trợ đổi tên, màu, ẩn/hiện và khóa layer. Có thể xóa layer tùy chỉnh đã trống. Layer mở khóa cho phép chỉnh độ dày nét và hình học.

| Công cụ | Phím lệnh |
| --- | --- |
| LINE, POLYLINE, ARC, CIRCLE, RECTANGLE, DIMENSION | `L`, `PL`, `A`, `C`, `REC`, `DIM` |
| MOVE, COPY, ROTATE, MIRROR, SCALE | `M`, `CO`, `RO`, `MI`, `SC` |
| FILLET, TRIM, EXTEND, OFFSET, DELETE | `F`, `TR`, `EX`, `O`, `E` |

FILLET tạo cung tiếp tuyến giữa hai đoạn thẳng. TRIM và EXTEND chỉnh đoạn thẳng theo giao điểm với biên, gồm đường thẳng, đa tuyến hoặc cung. OFFSET hỗ trợ đoạn thẳng, cung, đường tròn và đa tuyến thẳng. DIMENSION ghi kích thước thẳng theo đơn vị bản vẽ.

### Nhập và xuất

- **SVG, PNG, JPG:** Nền tham chiếu được khóa khi nhập. SVG giữ viewBox và kích thước vật lý khai báo nếu có. PNG/JPG mặc định 1 mm/pixel. Có thể mở khóa nền để nhập tọa độ và kích thước chính xác.
- **Xuất:** JSON chứa toàn bộ layout và graph. SVG có hình học cùng ảnh nền đang hiện. DXF xuất hình học 2D với layer và đơn vị, dùng đường và chữ cho DIMENSION. Bản xuất DXF mang hình học đã triển khai của block và tuyến AGV. Dùng JSON để giữ cấu hình RFID, tuyến, vùng và ảnh nền.

### Navigation Graph và phiên bản

- Dùng **Đặt điểm** để tạo RFID, điểm chờ, trạm sạc, điểm lấy/giao hàng, máy, nút gọi, điểm chuyển làn hoặc giao điểm. Dùng **Tuyến AGV** / **Tuyến cong** để nối hai điểm, hoặc chọn hình CAD rồi dùng **Đổi CAD thành tuyến**. Các hình CAD khác tiếp tục là bản vẽ tham chiếu.
- Trong **Thuộc tính**, sửa mã RFID, hướng xe, tên và ghi chú, hoặc đặt hướng chạy, tốc độ tối đa (mm/s), chi phí và cờ cho phép của tuyến. Nút gọi lưu mã, điểm gọi, địa chỉ PLC dạng khai báo và ưu tiên. Vùng giao thông lưu đa giác, tuyến và số xe tối đa để dùng khi mở rộng bộ điều phối.
- Dùng **Kiểm tra graph** để tìm điểm rời, RFID trùng, tuyến lỗi hoặc điểm không tới được. Trong **Navigation Graph**, chọn cặp điểm và Dijkstra hoặc A* để xem đường, chiều dài và xe mô phỏng chạy theo tuyến.
- Kỹ sư hoặc quản trị nhà máy có thể sửa và công bố. Thay đổi tự lưu sau khoảng 1,7 giây hoặc lưu ngay bằng **Lưu nháp** hay `Ctrl+S`. Người xem và vận hành chỉ đọc bản công bố. Khi có xung đột, giữ phần đang chỉnh bằng xuất JSON rồi tải lại bản nháp chung. **Khôi phục** đưa bản lưu trữ vào nháp. Chọn **Công bố** để đưa bản nháp vào vận hành mô phỏng và lưu trữ bản công bố trước đó.

## Sử dụng

- **Tổng quan**, **Giám sát AGV** và **Bản đồ Realtime** hiển thị tổng số xe, trạng thái, pin, vị trí và kết nối WebSocket của nhà máy đang chọn.
- Tác vụ và điều phối tự động được xử lý trên PLC. Website giữ dữ liệu lịch sử PostgreSQL và tiếp tục giám sát xe, mức pin, sạc và lỗi.
- **Quản lý trạm sạc** tạo yêu cầu mô phỏng đến điểm dạng trạm sạc. Xe ở trạng thái sạc trong 15 giây rồi đạt pin 100%. **Lịch sử cảnh báo** hiển thị thời gian bắt đầu, kết thúc và xác nhận.
- **Quản lý nhà máy** có sẵn NM1, NM3, NM9, CN8 và ATI. Quản trị hệ thống có thể thêm nhà máy. Nhà máy mới có layout mẫu và có thể thêm xe từ **Kết nối PLC**.
- **Quản lý tài khoản** cấp các quyền sau cho từng nhà máy. API và WebSocket tra quyền hiện tại trong PostgreSQL. Thu hồi quyền truy cập sẽ đóng đăng ký WebSocket của nhà máy đó.

| Quyền | Phạm vi |
| --- | --- |
| Xem | Xem trạng thái, layout, trạm sạc và lỗi |
| Thiết kế | Quyền xem, lưu nháp, công bố và khôi phục layout |
| Cấu hình thiết bị | Kết hợp với quyền Thiết kế để quản lý kết nối, tag, mẫu và chẩn đoán PLC tại nhà máy |
| Vận hành | Quyền xem và xác nhận lỗi |
| Quản trị nhà máy | Các quyền trên, cấu hình AGV/PLC, cài đặt và quản lý người dùng cấp dưới tại nhà máy |
| Quản trị hệ thống | Tất cả nhà máy, thêm nhà máy và cấp hoặc thu hồi quyền quản trị theo nhà máy |

Quyền Thiết kế và Vận hành có thể cấp đồng thời. Tài khoản V0.1 có vai trò `engineer` được cấp cả hai quyền để giữ chức năng trước đây.

## Mitsubishi FX5U và Mock PLC

### Thử với Mock PLC

Từ thư mục `server`, mở một cửa sổ PowerShell để chạy Mock trên loopback.

```powershell
node plc/mock.js
```

Từ thư mục gốc ở cửa sổ khác, khai báo đúng endpoint Mock loopback.

```powershell
$env:PLC_ALLOWED_ENDPOINTS='127.0.0.1:15000'
npm run dev
```

1. Trong **Kết nối PLC**, chọn AGV và lưu `127.0.0.1`, cổng `15000`, định tuyến mặc định, chế độ **Real Read Only** và **Bật kết nối**.
2. Trong **Quản lý tag PLC**, tạo ít nhất một tag đang bật. Mock cung cấp `D9000` SOC, `D9002` trạng thái, `D9003` mã lỗi và `D9004` heartbeat kiểu `UINT16`, `D9010–D9011` RFID kiểu `UINT32` Low Word First, cùng `M10` dừng khẩn kiểu `BOOL`. Gán tín hiệu tương ứng trong Tag Manager. Có thể lưu các tag thành mẫu và áp dụng cho nhiều AGV.
3. Trên **Kết nối PLC**, chọn **Kiểm tra SLMP**. Sau khi xác nhận đọc thành công, bật kết nối của AGV để chạy polling. Tạo điểm RFID có mã `2` trong Layout Editor rồi công bố để xem Mock trên bản đồ.

### Cấu hình và phạm vi đọc

- `PLC_ALLOWED_ENDPOINTS` chỉ dùng để khai báo ngoại lệ loopback cho Mock cục bộ. PLC thật dùng IPv4 riêng qua routing nội bộ.
- SLMP dùng TCP Binary 3E, lệnh đọc `0401` với subcommand `0000` cho Word và `0001` cho Bit. Driver hỗ trợ D, M, R, SD, SM, X, Y, W và B trong phạm vi CPU được cấu hình. X/Y nhập theo bát phân và B/W theo thập lục phân. `D100.3` đọc bit 3 của Word theo chỉ số thập phân 0–15. Thiết bị từ xa kiểm tra vùng thanh ghi có thực và báo end code. [Tài liệu SLMP của Mitsubishi Electric](https://dl.mitsubishielectric.com/dl/fa/document/manual/plcf/jy997d56001/jy997d56001k.pdf)
- Các nhóm mặc định đọc RFID/trạng thái/lỗi 200 ms, motor/PID 500 ms, điện áp/dòng 1.000 ms, SOC 2.000 ms và cấu hình 5.000 ms. Có thể chỉnh trên tag. Chu kỳ tối thiểu trên kết nối áp dụng cho mọi tag của AGV.
- Polling mở kết nối cho AGV có cấu hình Real và đang bật. Mặc định tối đa 32 kết nối và 8 yêu cầu đồng thời. D20 là thanh ghi kiểm tra SLMP của giao thức tuyến FX5U đang dùng.
- **Giám sát Realtime** và **Chi tiết AGV** dùng cache WebSocket theo nhà máy. Tag có giá trị, timestamp và chất lượng GOOD, STALE hoặc BAD. Bản đồ giữ vị trí RFID cuối xác nhận, đánh dấu RFID lạ và thể hiện hướng hoặc đích khi có dữ liệu. Để tô tuyến xác nhận, gán **Mã tuyến PLC** trong thuộc tính tuyến CAD và ánh xạ tín hiệu **Mã tuyến xác nhận**. Cấu hình di trú có thể nhận quy ước cũ `P<số RFID>`. Kết nối mới dùng mã RFID khai báo trên layout công bố.
- **Xu hướng lịch sử** đọc các mẫu GOOD đã lấy xuống theo `PLC_HISTORY_INTERVAL_MS` (mặc định 15.000 ms). `PLC_HISTORY_RETENTION_DAYS` (mặc định 30) áp dụng cho mẫu, sự kiện truyền thông và cảnh báo đã kết thúc. Cảnh báo đang mở được giữ lại. Dữ liệu polling tốc độ cao ở trong bộ nhớ.
- Website phục vụ giám sát. Mạch an toàn và chức năng dừng khẩn do PLC và thiết bị an toàn chuyên dụng đảm nhiệm. Chế độ PLC chỉ đọc gửi các yêu cầu đọc SLMP.

## Kiểm thử

```powershell
npm test
$env:RUN_INTEGRATION = '1'
npm test
Remove-Item Env:RUN_INTEGRATION
```

Kiểm thử tích hợp dùng schema PostgreSQL độc lập và Mock FX5U trên loopback. Bao gồm phân quyền file/API/WebSocket, nhập và thay thế bản đồ, UID UINT32, PLC Preview, Simulation cùng AGV chỉ đọc, end code, timeout, reconnect, lịch sử và các bài hồi quy CAD/RFID. Tài khoản PostgreSQL cần quyền tạo schema.
