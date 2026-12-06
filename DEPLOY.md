# Deploy BangBang lên server

Hướng dẫn đưa game lên một máy chủ (VPS) để người khác vào chơi qua `http://<IP-server>:<cổng>/html5/`.

> `Choi_Ngay.bat` chỉ dùng để chơi trên **một máy**: nó bind `127.0.0.1` và tự chọn cổng. Trên server phải chạy `server/app.py` trực tiếp như dưới đây.

## 1. Yêu cầu

| Mục | Ghi chú |
|---|---|
| Hệ điều hành | **Windows Server / Windows 10–11 64-bit** (khuyên dùng — có sẵn Python portable trong `runtime/python`). Linux xem mục 8. |
| Dung lượng | ≥ 5 GB trống (`www` ~3.1 GB, `data` ~60 MB và tăng dần). |
| Mạng | IP public; mở **1 cổng TCP** cho HTTP (ví dụ `19083`). |
| Phần mềm | Không cần cài Python/pip. Cần `git` nếu deploy bằng git. |

## 2. Đưa code lên server

**Cách A — git clone** (dễ cập nhật về sau):

```powershell
cd C:\
git clone https://github.com/tkvang20x/bang_bang.git BangBang
cd C:\BangBang
```

Repo nặng (~3 GB), clone sẽ lâu.

**Cách B — copy thư mục**: nén toàn bộ thư mục game trên máy dev, chép lên server rồi giải nén vào `C:\BangBang`. Phải có đủ `data`, `runtime`, `server`, `www`.

Kiểm tra nhanh sau khi chép:

```powershell
cd C:\BangBang
.\runtime\python\python.exe -I -B -X utf8 server\portable_launcher.py --check
```

Kết quả mong đợi: một dòng JSON có `"database": "ok"`.

## 3. Mở cổng tường lửa

Trên Windows (PowerShell chạy Admin):

```powershell
New-NetFirewallRule -DisplayName "BangBang HTTP" -Direction Inbound -Protocol TCP -LocalPort 19083 -Action Allow
```

Nếu VPS có tường lửa riêng của nhà cung cấp (Security Group, Firewall panel…), mở thêm cổng `19083/TCP` ở đó.

**Chỉ mở cổng HTTP.** Không mở cổng native `49119`: với `--html5-local` nó chỉ nghe trên `127.0.0.1`, trình duyệt đi qua WebSocket `/html5/ws` trên cổng HTTP.

## 4. Chạy server

Tạo file `C:\BangBang\Chay_Server.bat`:

```bat
@echo off
cd /d "%~dp0"
title BangBang SERVER
"%~dp0runtime\python\python.exe" -B -X utf8 "%~dp0server\app.py" ^
  --bind 0.0.0.0 --port 19083 ^
  --html5-local --native-port 49119 ^
  --enable-admin-buff --admin-key-file "%~dp0data\admin_buff.key" ^
  --log-level WARNING
pause
```

Ý nghĩa tham số:

| Tham số | Tác dụng |
|---|---|
| `--bind 0.0.0.0` | Nhận kết nối từ mọi IP (bắt buộc để người ngoài vào được). |
| `--port 19083` | Cổng HTTP + WebSocket. Phải khớp cổng đã mở ở mục 3. |
| `--html5-local` | Chỉ chạy client HTML5; server game nội bộ (`--native-port`) bind loopback, không bật Flash policy/HTTPS. |
| `--enable-admin-buff` | Bật web buff (quản lý tài khoản, gửi đồ). Chỉ truy cập được từ chính server. Bỏ nếu không cần. |
| `--log-level` | `WARNING` khi chạy thật; `DEBUG` ghi cả gói tin raw, chỉ dùng khi tìm lỗi. |

Chạy `Chay_Server.bat`, rồi kiểm tra:

- Trên server: mở `http://127.0.0.1:19083/health` → phải trả JSON có `"ok": true`.
- Từ máy khác: mở `http://<IP-server>:19083/html5/` → vào được màn đăng nhập.

Game chạy được qua HTTP thường bằng IP nhờ `www/html5/secure_context_polyfill.js` (thay thế `crypto.subtle`/`crypto.randomUUID` mà trình duyệt ẩn khi không phải HTTPS/localhost).

## 5. Chạy nền và tự khởi động cùng Windows

Khuyên dùng [NSSM](https://nssm.cc/) để biến server thành Windows Service (tự restart khi crash, tự chạy khi reboot):

```powershell
nssm install BangBang "C:\BangBang\runtime\python\python.exe" "-B -X utf8 C:\BangBang\server\app.py --bind 0.0.0.0 --port 19083 --html5-local --native-port 49119 --enable-admin-buff --admin-key-file C:\BangBang\data\admin_buff.key --log-level WARNING"
nssm set BangBang AppDirectory C:\BangBang
nssm set BangBang AppStdout C:\BangBang\data\server_stdout.log
nssm set BangBang AppStderr C:\BangBang\data\server_stderr.log
nssm start BangBang
```

Quản lý: `nssm stop BangBang`, `nssm restart BangBang`, `nssm status BangBang`.

Không chạy đồng thời service và `Chay_Server.bat`/`Choi_Ngay.bat` trên cùng thư mục — cùng dùng một database.

## 6. Quản trị (web buff, tài khoản)

- Web buff chỉ chấp nhận truy cập từ chính server: Remote Desktop vào server rồi mở `http://127.0.0.1:19083/admin/buff/`.
- Khóa mở web buff nằm trong `data\admin_buff.key` (tự tạo ở lần chạy đầu). Không chia sẻ file này.
- Tạo tài khoản cho người chơi trong **Quản lý tài khoản**; người chơi phải đăng nhập game một lần để tạo nhân vật trước khi gửi đồ.
- Chi tiết thao tác xem `README.md` mục 5–6.

## 7. Cập nhật phiên bản mới

`data/bangbang.sqlite3` **được track trong git** và chứa dữ liệu người chơi thật trên server. Làm đúng thứ tự để không mất dữ liệu:

```powershell
cd C:\BangBang
nssm stop BangBang                      # 1. Dừng server (hoặc Ctrl+C cửa sổ BAT)

# 2. Sao lưu toàn bộ data
$stamp = Get-Date -Format yyyyMMdd-HHmmss
Copy-Item data "C:\BangBang_backup\data-$stamp" -Recurse

# 3. Xem bản mới có đụng tới database không
git fetch origin
git diff --stat HEAD origin/main -- data/bangbang.sqlite3

# 4. Cập nhật code
git pull
```

- Nếu bước 3 **không** liệt kê `bangbang.sqlite3`: `git pull` chạy bình thường, database giữ nguyên.
- Nếu **có**: `git pull` sẽ báo lỗi vì database trên server đã thay đổi. **Không** dùng `git checkout -- data/` hay `git reset --hard` (sẽ ghi đè dữ liệu người chơi). Cách xử lý: `git stash` → `git pull` → chép lại `bangbang.sqlite3` từ bản sao lưu ở bước 2 vào `data\` → `git stash drop`.

```powershell
nssm start BangBang                     # 5. Chạy lại
```

Sau đó kiểm tra lại `/health` và đăng nhập thử như mục 4. Người chơi nên bấm **Ctrl+F5** để tải lại client mới.

## 8. Sao lưu định kỳ

Cách an toàn nhất: dừng server rồi chép cả thư mục `data`.

Sao lưu nóng khi server đang chạy (dùng SQLite backup API, không chép file trực tiếp):

```powershell
cd C:\BangBang
.\runtime\python\python.exe -c "import sqlite3,time; s=sqlite3.connect('data/bangbang.sqlite3'); d=sqlite3.connect(f'C:/BangBang_backup/bangbang-{time.strftime(\"%Y%m%d-%H%M%S\")}.sqlite3'); s.backup(d); d.close(); s.close()"
```

Có thể đặt lệnh này vào Task Scheduler chạy hằng ngày. Không xóa `bangbang.sqlite3-wal` / `-shm` khi server đang chạy.

## 9. Chạy trên Linux (chưa kiểm thử)

Server chỉ dùng thư viện chuẩn Python và có sẵn thư viện native cho Linux (`server/native/*.so`), nhưng gói portable chỉ đi kèm Python cho Windows. Nếu dùng Linux:

1. Cài Python **3.13** 64-bit.
2. Chạy:
   ```bash
   cd /opt/bangbang
   python3.13 -B -X utf8 server/app.py --bind 0.0.0.0 --port 19083 \
     --html5-local --native-port 49119 \
     --enable-admin-buff --admin-key-file data/admin_buff.key --log-level WARNING
   ```
3. Dùng systemd để chạy nền; mở cổng bằng `ufw allow 19083/tcp`.
4. Truy cập web buff qua SSH tunnel: `ssh -L 19083:127.0.0.1:19083 user@server` rồi mở `http://127.0.0.1:19083/admin/buff/` trên máy mình.

Kiểm tra kỹ đăng nhập, vào trận và mua/bán đồ trước khi cho người chơi vào.

## 10. Tùy chọn: tên miền + HTTPS

Không bắt buộc. Nếu có tên miền, đặt reverse proxy (Caddy/Nginx) phía trước, proxy cả HTTP và WebSocket `/html5/ws` về `127.0.0.1:19083`, giữ nguyên header `Host` (server kiểm tra same-origin cho WebSocket). Khi đó chạy `app.py` với `--bind 127.0.0.1` và chỉ mở cổng 80/443.

Ví dụ `Caddyfile`:

```
game.example.com {
    reverse_proxy 127.0.0.1:19083
}
```

## 11. Lỗi thường gặp

| Hiện tượng | Kiểm tra |
|---|---|
| Máy khác không mở được trang | Đã `--bind 0.0.0.0`? Đã mở cổng ở cả Windows Firewall và tường lửa nhà cung cấp VPS? |
| Trang mở nhưng kẹt khi tải/kết nối | Mở DevTools (F12) → Console/Network xem WebSocket `/html5/ws` có lỗi 403 không; truy cập đúng `http://IP:cổng`, không qua proxy đổi `Host`. |
| `Could not bind port` | Cổng đang bị chiếm — có server khác (BAT/service) đang chạy. |
| Web buff báo sai địa chỉ / 403 | Chỉ mở được bằng `127.0.0.1` trên chính server (hoặc SSH tunnel). |
| `git pull` báo `bangbang.sqlite3` sẽ bị ghi đè | Làm theo mục 7, không reset/checkout database. |
