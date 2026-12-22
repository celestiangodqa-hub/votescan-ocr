# VoteScan OCR

Website OCR minh chứng bình chọn (HTML, CSS, JavaScript thuần). Phiên bản xuất từ VoteScan OCR hiện tại, hỗ trợ nhiều ảnh và kiểm tra mã đơn hàng trùng.

## Chạy trên máy
Không cần npm install, API key hay database. Từ thư mục này, chạy:
```bash
python3 -m http.server 8000
```
Mở http://localhost:8000. Không mở index.html bằng file:// vì Web Worker và WebAssembly cần HTTP(S).

## Đưa lên GitHub
1. Giải nén ZIP và thêm toàn bộ nội dung vào repository GitHub (để index.html ở thư mục gốc).
2. Commit/push lên nhánh main.
3. Nếu muốn dùng GitHub Pages, chọn Settings → Pages, triển khai từ nhánh main, thư mục / (root). Nếu dùng Vercel, chọn dự án static không cần build command.

## Cấu trúc
- index.html: giao diện chính.
- style.css: định dạng.
- app.js: quản lý danh sách ảnh, xử lý OCR từng ảnh, hiển thị và xuất JSON.
- extract.js: trích xuất các trường từ văn bản OCR.
- duplicates.js: phát hiện mã đơn hàng trùng.
- ocr/: Tesseract.js, Web Worker, WebAssembly và dữ liệu ngôn ngữ Việt/Anh kèm thông báo bản quyền.

## Quy tắc kiểm tra
So sánh mã đơn hàng chính xác, phân biệt hoa/thường, bỏ dấu # đầu mã và khoảng trắng ngoài mã. Chỉ kiểm tra trong danh sách hiện tại. Các mã chưa đọc được hoặc không hợp lệ cần đối chiếu thủ công. Sửa mã hoặc xóa ảnh sẽ tính lại trạng thái trùng. OCR không xác thực tính chân thực của ảnh; cần đối chiếu các ký tự dễ nhầm.

Ảnh được xử lý trong bộ nhớ trình duyệt, không gửi ảnh lên server hay lưu lịch sử. Không chứa ảnh minh chứng mẫu hay thông tin đăng nhập.
