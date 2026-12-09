# Lưu đợt chấm trên Supabase

Đợt chấm và ảnh bài làm được lưu trên Supabase, dùng chung cho mọi giáo viên đăng nhập.
Trang chấm vẫn nói chuyện với Apps Script như cũ (đăng nhập bằng trang tính `GiaoVien`);
Apps Script là nơi duy nhất giữ khóa bí mật của Supabase, nên khóa không nằm trong trang web.

## Cài đặt (làm một lần)

1. Vào https://supabase.com, tạo tài khoản và một project mới (gói miễn phí là đủ).
   Chọn vùng gần Việt Nam, ví dụ Singapore.
2. Trong project: **SQL Editor** -> **New query** -> dán toàn bộ nội dung `supabase/schema.sql` -> **Run**.
   Lệnh này tạo bảng `dot_cham` và kho ảnh `dot-cham` (riêng tư).
3. Lấy hai thông tin kết nối:
   - **Project URL**: Project Settings -> **Data API** (dạng `https://xxxx.supabase.co`).
   - **Khóa bí mật**: Project Settings -> **API Keys** -> khóa **secret** (`sb_secret_...`),
     hoặc khóa `service_role` ở tab *Legacy API keys*.
4. Mở Apps Script của dự án -> **Project Settings** (biểu tượng bánh răng) -> **Script properties**
   -> **Add script property**, thêm hai dòng:

   | Property | Giá trị |
   |---|---|
   | `SUPABASE_URL` | Project URL ở bước 3 |
   | `SUPABASE_SERVICE_KEY` | khóa bí mật ở bước 3 |

5. Dán `apps-script/Code.gs` mới vào Apps Script, chọn hàm `kiemTraSupabase` rồi bấm **Run**
   (cấp quyền khi được hỏi). Xem **Execution log**: phải thấy "Bảng dot_cham: OK" và "Kho ảnh dot-cham: OK".
6. **Deploy** -> **Manage deployments** -> biểu tượng bút chì -> **Version: New version** -> **Deploy**.

## Lưu ý

- **Không bao giờ** dán khóa bí mật vào trang web, vào `Code.gs`, vào GitHub hoặc gửi cho người khác.
  Khóa này có toàn quyền với dữ liệu. Nếu lộ, vào Project Settings -> API Keys để tạo khóa mới rồi sửa lại Script property.
- Xóa một đợt chấm là xóa hẳn khỏi Supabase (khác Drive không có thùng rác).
- Dự án gói miễn phí có thể bị tạm dừng khi không dùng trong thời gian dài; vào Dashboard bấm **Restore** để chạy lại, dữ liệu không mất.
- Dung lượng gói miễn phí có hạn (cơ sở dữ liệu và kho ảnh). Xem mục Usage trong Dashboard nếu lưu nhiều đợt.
- Chỉ phần **đợt chấm đã lưu** nằm trên Supabase. Đáp án/danh sách lớp đang mở trên màn hình, công bố điểm cho học sinh
  và ghi lỗi máy vẫn dùng Google Sheet/Drive như trước.
