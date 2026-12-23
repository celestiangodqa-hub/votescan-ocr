# CONGB Làn Sóng Xanh 2026 — Leader & Member

Website kiểm tra minh chứng bình chọn với Supabase Auth, Supabase PostgreSQL và Storage riêng tư. OCR chạy trên thiết bị bằng Tesseract.js; Vercel Functions xử lý đăng nhập, API lưu dữ liệu và tạo URL ảnh riêng tư.

## Quy trình nghiệp vụ

- Member tự đăng ký bằng email, Threads, Zalo và mật khẩu (ít nhất 10 ký tự, tối đa 72 byte). Database tự sinh mã 6 ký tự duy nhất, tự đăng nhập và hiển thị mã để lưu lại; không cần mã mời. Leader dùng mã kích hoạt 16 ký tự do SQL cấp. Mã cũ 16 ký tự tiếp tục đăng nhập/kích hoạt; không thay đổi tài khoản hiện có. Không cho tự chọn role.
- Tên hiển thị là Threads. Email là thông tin liên hệ tự khai; chưa có bước xác nhận quyền sở hữu email. Mật khẩu do Supabase Auth quản lý; không lưu mật khẩu rõ trong bảng ứng dụng.
- Chọn nhiều ảnh, quét OCR, đối chiếu mã đơn rồi nhấn **Lưu kết quả**. Một proof có xác nhận thanh toán được OCR nhận diện, mã đúng định dạng, nghệ sĩ hợp lệ, không trùng mã toàn hệ thống sẽ được ghi nhận **+10 vote**. Bắt buộc nhận diện CONGB, có tổng điểm sau vote, mã đơn và dòng xác nhận thanh toán. Không trích xuất hoặc yêu cầu gói điểm; credit cố định 10.
- Mã đơn phân biệt chữ hoa/thường; bỏ dấu # đầu mã và khoảng trắng ngoài mã. Chỉ tự sửa ký tự OCR ó/Ó thành số 6 (bao gồm dấu sắc dạng tổ hợp), không đổi chữ o/O thành số. Thời gian giao dịch có thể trống nếu ảnh không hiển thị; thời gian gửi được lưu riêng theo server. Không có xác minh trực tiếp với Eventista: OCR và khai báo không chứng minh giao dịch thật.
- Sau khi quét, giao diện đối chiếu qua RPC với toàn bộ mã đã được ghi nhận trong kho chung, không giới hạn thời gian/người nộp. V2.7 đối chiếu mã chuẩn và các mã OCR của hồ sơ đã được Leader duyệt, kể cả hồ sơ cũ; không trả về thông tin người nộp cho Member. Chưa duyệt không giữ chỗ mã. Nếu kết nối lỗi, hiển thị chưa đối chiếu thay vì xác nhận không trùng. Kiểm tra sơ bộ không thay thế kiểm tra khi lưu. Database có khóa duy nhất mã đơn. Gửi lại cùng request không cộng điểm hai lần; ảnh khác cùng mã hoặc ảnh OCR lỗi tạo hồ sơ chờ duyệt, không cộng vote. Chỉ ảnh chờ duyệt được tải lên bucket private (giữ ảnh gốc tối đa 25 MiB, các định dạng thông dụng).
- Leader xem ảnh, sửa dữ liệu và duyệt hoặc từ chối. Duyệt chỉ thành công nếu đã có ảnh và mã đơn sửa/nhập là duy nhất, nghệ sĩ CONGB và có tổng điểm sau vote; được +10 vote cho người nộp. Không cho phép leader đếm lại một mã đã được tính, kể cả mã OCR đã liên kết với mã chính thức. Nếu một mã OCR có nhiều kết quả sửa khác nhau, chuyển vào hàng chờ duyệt, không tự gán chủ sở hữu. Danh sách hồ sơ hiển thị mã chính thức sau duyệt; mã OCR gốc chỉ dùng để đối chiếu/audit. Ảnh chờ duyệt đã xử lý vẫn giữ trong bucket phục vụ đối chiếu; chưa thiết lập tự động xóa. Leader nên xóa theo chính sách lưu giữ dữ liệu sau khi không còn cần.
- Member xem lịch sử cá nhân, hồ sơ cần duyệt và BXH. Leader xem tất cả thành viên, đơn đã lưu, lần nộp trùng, hàng chờ duyệt. BXH chỉ hiện member hoạt động, có tên Threads, số proof và vote, không hiển thị email/số Zalo. Cùng số vote thì đồng hạng.
- Lỗi tải ảnh có nút Lưu kết quả để thử lại. Không đóng trang hoặc bỏ ảnh đang chờ tải; nếu chưa upload hoàn chỉnh, leader sẽ thấy hồ sơ chưa có ảnh.

## A. Tạo Supabase project mới

1. Vào https://supabase.com/dashboard/ và tạo project mới, không chạy SQL trên database vote cũ.
2. Trong SQL Editor, mở New query, dán toàn bộ file `sql/01_setup.sql`, nhấn Run. Script tạo bảng, RPC, trigger Auth, ràng buộc unique và private bucket `votescan-reviews`. Chạy một lần trên project mới, sau đó chạy thêm `sql/10_upgrade_v2.4_no_package.sql` , `sql/11_upgrade_v2.5_proof_date.sql` , `sql/12_upgrade_v2.6_mail_kpi.sql` và `sql/13_upgrade_v2.7_ocr_alias.sql` theo thứ tự.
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

**Nếu đã cài V2.6:** chạy `sql/13_upgrade_v2.7_ocr_alias.sql`, rồi cập nhật code V2.7. Migration có thể chạy lại và không reset dữ liệu. Nếu còn ở phiên bản trước, chạy phần migration còn thiếu theo thứ tự đến file 13. Không chạy lại migration cũ sau file 13.


**Nếu đã cài V2.5:** chạy `sql/12_upgrade_v2.6_mail_kpi.sql` trong SQL Editor rồi chạy file 13 và cập nhật code V2.7. KPI áp dụng từ ngày Leader đặt đến khi đổi, theo giờ Việt Nam. Không chạy migration 01–11 sau migration 12.

**Nếu đã cài V2.4:** chạy `sql/11_upgrade_v2.5_proof_date.sql` rồi chạy file 12, file 13 và cập nhật code V2.7. Giữ nguyên tất cả dữ liệu và giờ nộp cũ. Không chạy lại migration 01–10 sau file 11.

**Nếu đã cài V2.3:** chạy `sql/10_upgrade_v2.4_no_package.sql` rồi chạy file 11 và file 12 rồi chạy file 13 và cập nhật code V2.7. Không chạy lại các migration cũ sau file 10. Cột gói điểm lịch sử giữ nguyên, không còn hiển thị hoặc điền cho proof mới.

**Nếu đã cài V2.2:** chạy `sql/09_upgrade_v2.3_global_check.sql` trong SQL Editor. Sau đó chạy `sql/10_upgrade_v2.4_no_package.sql` và tiếp tục chạy file 11, 12 và 13 trước khi cập nhật code V2.7. Nếu đang dùng V2.1, chạy nâng cấp V2.2 bên dưới trước, rồi chạy V2.3, V2.4, V2.5, V2.6 và V2.7. Không đổi cấu hình Vercel.

Nếu đã cài V2.1: chỉ chạy **`sql/08_upgrade_v2.2.sql`** trong SQL Editor, tiếp theo 09, 10, 11, 12 và 13, trước khi cập nhật frontend/API. Script bao gồm sửa đăng ký, kho tài khoản, điều kiện proof và đối chiếu theo ngày. Có thể chạy lại an toàn; không xóa dữ liệu. Nếu đang dùng V2.0 chưa nâng cấp tự đăng ký, chạy `sql/03_upgrade_self_registration.sql` trước.

Điểm đã ghi nhận trước nâng cấp giữ nguyên; proof được chấp nhận sau nâng cấp cộng 10 vote. Không tự cộng lại điểm của proof lịch sử. Leader duyệt proof lỗi cũ sau nâng cấp dùng luật mới.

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
| VOTE_MAIL_VAULT_KEY | Khóa AES-256-GCM mới, 64 ký tự hex ngẫu nhiên |

Lấy giá trị trong dashboard Supabase, mục API Keys / Connect. **Chỉ** nhập secret/service_role vào Vercel Environment Variables phía server. Không điền vào JS public, không gửi vào chat, không đặt prefix PUBLIC/NEXT_PUBLIC, không commit .env. Bật biến cho Production và Preview nếu cần test preview. Sau khi lưu biến, Redeploy.

Riêng khóa kho mail: trên Mac mở Terminal, chạy `openssl rand -hex 32`. Sao chép toàn bộ 64 ký tự kết quả vào biến `VOTE_MAIL_VAULT_KEY` trên Vercel (Production). Giữ bản dự phòng khóa ở trình quản lý mật khẩu, không đưa khóa vào source, GitHub hoặc chat. Mất hoặc đổi khóa sẽ khiến mật khẩu cũ không thể giải mã, trừ khi phục hồi khóa gốc. Mật khẩu kho mail được AES-256-GCM mã hóa trước khi ghi database, chỉ trả về khi Leader hoặc chính Member được giao bấm Hiện. Mật khẩu đăng nhập website vẫn được Supabase Auth quản lý riêng.

Sau đó mở Vercel URL: Member chọn Đăng ký Member, nhập thông tin, lưu mã 6 ký tự vừa sinh. Leader chọn Kích hoạt mã với mã 16 ký tự đã cấp. Sau đó đăng nhập bằng mã + mật khẩu. Password và token không nằm trong file code. Cookie phiên đăng nhập là HttpOnly, SameSite=Strict, Secure. Cần HTTPS để hoạt động; không mở index.html bằng file://.

## C. Kho mail và tiến độ theo ngày

Leader mở Kho mail → Tải CSV mẫu hoặc chọn CSV của mình. Định dạng UTF-8:

```csv
email,password,member
account1@example.com,ExamplePassword123,ABC234
account2@example.com,ExamplePassword456,@ten_threads
```

Dùng mã đăng nhập thực của Member để tránh trùng tên. Hệ thống cũng nhận tên Threads duy nhất, không phân biệt hoa/thường hoặc dấu @ đầu. Hỗ trợ dấu phẩy, chấm phẩy, tab, BOM, trường trích dẫn bằng ngoặc kép; tối đa 20.000 dòng / 8 MB, chia lô 100. Các email lặp trong CSV, email đã có, Member không tồn tại hoặc tên trùng sẽ được báo/giữ nguyên. Tích cập nhật nếu muốn thay mật khẩu và/hoặc người nhận. Leader xem tất cả; Member chỉ xem được của mình. Bấm email để copy, mật khẩu ẩn mặc định và tự ẩn lại sau 30 giây. Chỉ nhập tài khoản thuộc quyền quản lý và đã được phép chia sẻ; không commit CSV thật vào GitHub hoặc gửi qua chat. Hệ thống không đăng nhập hoặc bình chọn tự động trên dịch vụ bên ngoài.

Member bấm **Hoàn thành** khi đã xong hoặc **Báo lỗi** chọn vô hiệu hóa/sai mật khẩu/lỗi khác. Một email chỉ hoàn thành một lần/ngày, kể cả chuyển cho Member khác; hoàn thành rồi được ẩn khỏi danh sách mặc định, có thể bật hiện. Ngày mới (00:00 giờ Việt Nam, UTC+7), tài khoản lại sẵn sàng; lịch sử không bị xóa. Mail lỗi có thể thử lại và hoàn thành, báo lỗi còn được ghi trong lịch sử ngày. Leader xem tiến độ từng Member và danh sách lỗi theo ngày, có thể nhập lại CSV với cùng email và mật khẩu đúng.

Mục tiêu proof = số mail hoàn thành × 5. Đối chiếu proof hợp lệ theo **ngày tính vote** do Member chọn trước khi lưu lô ảnh (giờ Việt Nam, mặc định hôm nay, không chọn tương lai). Proof duyệt muộn vẫn tính vào ngày đã chọn. Thời điểm upload thực tế là dữ liệu riêng; lịch sử cũ giữ đúng ngày thống kê trước nâng cấp. Member và Leader có thể chọn ngày xem tiến độ; nút Hoàn thành/Báo lỗi mail vẫn áp dụng hôm nay; hiển thị thiếu/thừa, chờ duyệt và số vote. Không chặn lưu proof vì Member có thể nộp trước khi bấm hoàn thành; Leader kiểm tra chênh lệch. Không ghép từng proof với email vì ảnh không hiển thị email. Không tính ảnh trùng/lỗi chưa duyệt.

### KPI số mail/ngày

Trong Kho mail → Tiến độ trong ngày, Leader chọn hôm nay, nhập KPI số mail/ngày của từng Member rồi bấm Lưu. Mục tiêu cố định cho hôm nay và các ngày tiếp theo; thay đổi bắt đầu từ ngày chỉnh sửa (UTC+7), không hồi tố ngày trước. Trong cùng một ngày, giá trị mới nhất là mục tiêu của cả ngày. Nhập 0 để bỏ KPI. Nếu chưa đặt KPI thì không tính vào tỷ lệ người đạt KPI.

Member thấy số mail hoàn thành / KPI, tỷ lệ, số còn thiếu hoặc vượt, mục tiêu proof = KPI × 5 và vote tương ứng = KPI × 50. Trong ngày, KPI của Member được tải lại khi mở Kho tài khoản, bấm Làm mới hoặc khoảng 30 giây trong khi đang mở tab. KPI không auto giao thêm mail, không chặn nộp proof và không đổi phép đối chiếu proof thực tế = mail đã hoàn thành × 5. Leader có thể xem KPI lịch sử nhưng không sửa trực tiếp ngày trước. Reset kho mail/proof không xóa cấu hình KPI.

## D. Kiểm tra vận hành

- Kích hoạt một leader và đăng ký hai member.
- Member A quét proof hợp lệ và lưu → +10. Member B nộp cùng mã → review, 0 vote.
- Member B nộp lỗi OCR → review, ảnh gốc tải lên private bucket, 0 vote.
- Leader xem ảnh và sửa sang mã thật khác, duyệt → +10 cho member B; từ chối proof trùng hoặc mã đã dùng.
- BXH và lịch sử reflect số vote đã ghi nhận, không dùng gói điểm OCR. Đăng xuất rồi đăng nhập member không thấy menu quản lý.
- Kiểm tra Storage: chỉ có ảnh trùng/lỗi, không có ảnh thành công.

## E. Kiểm thử offline và giới hạn

```bash
npm ci
npm test
```

Test DB dùng PostgreSQL nhúng PGlite với mock schema Auth/Storage, chạy SQL thật; test giao diện dùng JSDOM và test doubles cho API/OCR để kiểm tra luồng điều phối (không phải xác thực thật, không phải kết quả OCR của hệ thống live). Chưa kiểm thử tích hợp Auth/Storage và kho mail thực tế trên Supabase của bạn vì chưa có project/kết nối mới. Không deploy đè Site demo cũ và không thay đổi GitHub/Vercel của bạn trực tiếp.

OCR không phải xác thực giao dịch. Các trường OCR trên giao diện chỉ đọc; tuy nhiên người dùng có thể sửa dữ liệu phía client hoặc chỉnh sửa ảnh; để chống gian lận tuyệt đối cần xác minh mã với hệ thống bình chọn hoặc rà soát leader. Chưa có chức năng tự reset mật khẩu qua web; hỗ trợ thủ công qua Supabase Auth sau khi xác minh chủ tài khoản. Chưa có tự xóa ảnh hoặc hồi tố chỉnh sửa/xóa đơn đã chấp nhận; không nên xóa trực tiếp dữ liệu đã tính điểm nếu chưa có quy trình kiểm toán.

### V2.7 — Giới hạn OCR và mã sửa thủ công

Bản sửa không tự xóa/gộp đơn đã ghi nhận trước đây nếu từng bị cộng trùng. Kiểm tra dựa trên mã đơn, không phải hàm băm ảnh. Nếu OCR sinh mã sai hoàn toàn chưa từng thấy hoặc ảnh bị làm giả thì vẫn cần rà soát; sửa ó→6 không phải xác thực giao dịch. Mọi lần lưu và duyệt được tuần tự hóa bằng cùng khóa giao dịch DB để tránh tranh chấp giữa mã chính thức mới và mã OCR vừa được liên kết. Nếu một mã OCR đã liên kết với một đơn khác, hệ thống không tự cộng vote và Leader cần kiểm tra/chỉnh đúng mã thực tế.
