# CONGB Làn Sóng Xanh 2026 — Leader & Member

Website kiểm tra minh chứng bình chọn với Supabase Auth, Supabase PostgreSQL và Storage riêng tư. OCR chạy trên thiết bị bằng Tesseract.js; Vercel Functions xử lý đăng nhập, API lưu dữ liệu và tạo URL ảnh riêng tư.

## Quy trình nghiệp vụ

- Member tự đăng ký bằng email, Threads, Zalo và mật khẩu (ít nhất 10 ký tự, tối đa 72 byte). Database tự sinh mã 6 ký tự duy nhất, tự đăng nhập và hiển thị mã để lưu lại; không cần mã mời. Leader dùng mã kích hoạt 16 ký tự do SQL cấp. Mã cũ 16 ký tự tiếp tục đăng nhập/kích hoạt; không thay đổi tài khoản hiện có. Không cho tự chọn role.
- Tên hiển thị là Threads. Email là thông tin liên hệ tự khai; chưa có bước xác nhận quyền sở hữu email. Mật khẩu do Supabase Auth quản lý; không lưu mật khẩu rõ trong bảng ứng dụng.
- Chọn nhiều ảnh, quét OCR, đối chiếu mã đơn rồi nhấn **Lưu kết quả**. Một proof có xác nhận thanh toán được OCR nhận diện, mã đúng định dạng, nghệ sĩ và gói điểm hợp lệ, không trùng mã toàn hệ thống sẽ được ghi nhận **+5 vote**, bất kể gói điểm OCR.
- Mã đơn phân biệt chữ hoa/thường; bỏ dấu # đầu mã và khoảng trắng ngoài mã. Thời gian giao dịch có thể trống nếu ảnh không hiển thị; thời gian gửi được lưu riêng theo server. Không có xác minh trực tiếp với Eventista: OCR và khai báo không chứng minh giao dịch thật.
- Database có khóa duy nhất mã đơn. Gửi lại cùng request không cộng điểm hai lần; ảnh khác cùng mã hoặc ảnh OCR lỗi tạo hồ sơ chờ duyệt, không cộng vote. Chỉ ảnh chờ duyệt được tải lên bucket private (giữ ảnh gốc tối đa 25 MiB, các định dạng thông dụng).
- Leader xem ảnh, sửa dữ liệu và duyệt hoặc từ chối. Duyệt chỉ thành công nếu đã có ảnh và mã đơn sửa/nhập là duy nhất; được +5 vote cho người nộp. Không cho phép leader đếm lại một mã đã được tính. Ảnh chờ duyệt đã xử lý vẫn giữ trong bucket phục vụ đối chiếu; chưa thiết lập tự động xóa. Leader nên xóa theo chính sách lưu giữ dữ liệu sau khi không còn cần.
- Member xem lịch sử cá nhân, hồ sơ cần duyệt và BXH. Leader xem tất cả thành viên, đơn đã lưu, lần nộp trùng, hàng chờ duyệt. BXH chỉ hiện member hoạt động, có tên Threads, số proof và vote, không hiển thị email/số Zalo. Cùng số vote thì đồng hạng.
- Lỗi tải ảnh có nút Lưu kết quả để thử lại. Không đóng trang hoặc bỏ ảnh đang chờ tải; nếu chưa upload hoàn chỉnh, leader sẽ thấy hồ sơ chưa có ảnh.

## A. Tạo Supabase project mới

1. Vào https://supabase.com/dashboard/ và tạo project mới, không chạy SQL trên database vote cũ.
2. Trong SQL Editor, mở New query, dán toàn bộ file `sql/01_setup.sql`, nhấn Run. Script tạo bảng, RPC, trigger Auth, ràng buộc unique và private bucket `votescan-reviews`. Chạy một lần trên project mới.
3. Authentication → Settings / Sign In & Providers: tắt đăng ký công khai (Allow new users to sign up) và giữ Email provider bật. Website cho Member tự đăng ký qua API Vercel (Auth Admin), không dùng đăng ký trực tiếp Supabase. Email do member tự khai được admin-confirm; chưa xác minh quyền sở hữu. Có giới hạn cơ bản 20 lần đăng ký thành công/không thành công hợp lệ mỗi giờ theo IP băm HMAC; chưa có CAPTCHA, không ngăn bot phân tán.
4. Tạo code trong SQL Editor:
   ```sql
   select * from public.vs_generate_codes('leader',1);
   ```
   Số lượng tùy chỉnh. Mỗi lần thực thi sẽ tạo thêm mã. Chỉ gửi đúng mã Leader cho người được cấp; không đăng công khai. Member không cần cấp mã.
5. Xem danh sách code và trạng thái kích hoạt:
   ```sql
   select code,role,created_at,activated_at from public.vs_invites order by created_at desc,code;
   ```
   Xem UUID profile trong `public.vs_profiles` nếu cần khóa tài khoản: `update public.vs_profiles set active=false where id='UUID';`.

## A2. Nâng cấp Supabase đã cài bản V2

Chỉ chạy `sql/03_upgrade_self_registration.sql` một lần trong SQL Editor, trước khi cập nhật frontend/API. Không chạy lại SQL setup và không xóa dữ liệu. Giữ nguyên mã đăng nhập cũ, thành tích, hồ sơ và ảnh.

## B. Upload GitHub và deploy Vercel

Giải nén ZIP. Upload **toàn bộ cấu trúc thư mục**, không upload nguyên ZIP và không đưa file trong public/api/sql ra gốc. Dùng repository Private nếu có thể; không commit bất kỳ khóa bí mật nào.

```text
api/votescan.js       # Vercel API
public/index.html     # trang web
public/portal.js      # login, lịch sử, BXH, duyệt
public/app.js         # OCR hàng loạt
public/ocr/          # worker, WASM, dữ liệu ngôn ngữ
sql/                 # SQL database
tests/               # test offline
package.json
package-lock.json
vercel.json
.env.example
README.md
```

Nếu dùng repo V1, thay các file cũ bằng bản V2. Có thể để các file V1 tạm thời nhưng chỉ thư mục `public/` được phục vụ tĩnh. Vercel phải triển khai từ root của repo (nơi có package.json và api/), không chọn root là public.

Vercel project: Framework Preset **Other**, Root Directory **.**, Output Directory **public**, Build Command để trống (không cần build frontend), Install Command mặc định (npm install / npm ci). Bản này **cần npm install trên Vercel** để cài SDK Supabase cho serverless API. File vercel.json đã cấu hình output public.

### Environment Variables (Vercel → Project → Settings → Environment Variables)

| Key | Value |
|---|---|
| SUPABASE_URL | Project URL, ví dụ https://abc.supabase.co |
| SUPABASE_ANON_KEY | Supabase publishable key hoặc legacy anon key |
| SUPABASE_SERVICE_ROLE_KEY | Supabase secret key hoặc legacy service_role key |

Lấy giá trị trong dashboard Supabase, mục API Keys / Connect. **Chỉ** nhập secret/service_role vào Vercel Environment Variables phía server. Không điền vào JS public, không gửi vào chat, không đặt prefix PUBLIC/NEXT_PUBLIC, không commit .env. Bật biến cho Production và Preview nếu cần test preview. Sau khi lưu biến, Redeploy.

Sau đó mở Vercel URL: Member chọn Đăng ký Member, nhập thông tin, lưu mã 6 ký tự vừa sinh. Leader chọn Kích hoạt mã với mã 16 ký tự đã cấp. Sau đó đăng nhập bằng mã + mật khẩu. Password và token không nằm trong file code. Cookie phiên đăng nhập là HttpOnly, SameSite=Strict, Secure. Cần HTTPS để hoạt động; không mở index.html bằng file://.

## C. Kiểm tra vận hành

- Kích hoạt một leader và hai member bằng 3 code riêng.
- Member A quét proof hợp lệ và lưu → +5. Member B nộp cùng mã → review, 0 vote.
- Member B nộp lỗi OCR → review, ảnh gốc tải lên private bucket, 0 vote.
- Leader xem ảnh và sửa sang mã thật khác, duyệt → +5 cho member B; từ chối proof trùng hoặc mã đã dùng.
- BXH và lịch sử reflect số vote đã ghi nhận, không dùng gói điểm OCR. Đăng xuất rồi đăng nhập member không thấy menu quản lý.
- Kiểm tra Storage: chỉ có ảnh trùng/lỗi, không có ảnh thành công.

## D. Kiểm thử offline và giới hạn

```bash
npm ci
npm test
```

Test DB dùng PostgreSQL nhúng PGlite với mock schema Auth/Storage, chạy SQL thật; test giao diện dùng JSDOM và test doubles cho API/OCR để kiểm tra luồng điều phối (không phải xác thực thật, không phải kết quả OCR của hệ thống live). Chưa kiểm thử tích hợp Auth/Storage thực tế trên Supabase của bạn vì chưa có project/kết nối mới. Không deploy đè Site demo cũ và không thay đổi GitHub/Vercel của bạn trực tiếp.

OCR không phải xác thực giao dịch. Người dùng có thể sửa dữ liệu OCR, và ảnh có thể bị chỉnh sửa; để chống gian lận tuyệt đối cần xác minh mã với hệ thống bình chọn hoặc rà soát leader. Chưa có chức năng tự reset mật khẩu qua web; hỗ trợ thủ công qua Supabase Auth sau khi xác minh chủ tài khoản. Chưa có tự xóa ảnh hoặc hồi tố chỉnh sửa/xóa đơn đã chấp nhận; không nên xóa trực tiếp dữ liệu đã tính điểm nếu chưa có quy trình kiểm toán.
