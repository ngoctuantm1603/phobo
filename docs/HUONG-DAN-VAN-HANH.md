# Hướng dẫn vận hành PhoBo

Tài liệu dành cho nhân viên TDH sử dụng PhoBo hằng ngày. Ảnh được tạo từ dữ liệu test bằng `pnpm docs:capture`; tài khoản, Page và QR trong ảnh không phải dữ liệu thật.

## Bắt đầu

### 1. Đăng nhập

1. Mở PhoBo, nhập email và mật khẩu rồi chọn **Đăng nhập**.
2. Owner/Admin chưa bật MFA sẽ được chuyển thẳng tới màn thiết lập.
3. Nếu đăng nhập sai nhiều lần và bị khóa, chờ 15 phút rồi thử lại.

![Đăng nhập](img/01-login.png)

### 2. Bật MFA và quản lý phiên

1. Chọn **Tạo mã thiết lập**, quét QR bằng Google Authenticator, 1Password hoặc Authy.
2. Nhập mã 6 số và chọn **Bật MFA**; QR chỉ dùng để thiết lập, không gửi cho người khác.
3. Vào **Phiên đăng nhập** để xem thiết bị và **Thu hồi** phiên lạ.
4. Nếu mất app xác thực, Owner xác minh người dùng và thực hiện quy trình reset MFA nội bộ.

![Thiết lập MFA](img/02-mfa.png)
![Phiên đăng nhập](img/03-sessions.png)

### 3. Thành viên, mật khẩu và 6 vai trò

Ngay tại **Phiên đăng nhập**, dùng form **Đổi mật khẩu**: nhập mật khẩu hiện tại, mật khẩu mới tối thiểu 12 ký tự và xác nhận lại. Sau khi đổi thành công, web hiển thị số phiên khác đã bị thu hồi; phiên hiện tại vẫn dùng được. Owner/Admin mời thành viên ở **Thành viên & Brand**.

| Vai trò  | Quyền chính                                           |
| -------- | ----------------------------------------------------- |
| Owner    | Toàn quyền, quản trị, Meta, audit, thành viên         |
| Admin    | Gần như Owner, quản trị vận hành                      |
| Manager  | Quản lý Page/nhóm/tag, duyệt nội dung, chiến dịch     |
| Editor   | Tạo/sửa nội dung, upload media; quyền Page tùy grant  |
| Operator | Vận hành lịch đăng trên Page có grant publish         |
| Viewer   | Chỉ đọc; Page/insights phụ thuộc grant view/analytics |

**Grant** là quyền theo từng Page: `view`, `publish`, `approve`, `analytics`. Grant bổ sung cho vai trò, không thay vai trò.

![Thành viên và Brand](img/04-org.png)

## Kết nối Meta & Pages

### 1. Kết nối Meta

1. Owner/Admin mở **Kết nối Meta** và chọn kết nối tài khoản.
2. **Adapter Meta** là bộ nối PhoBo với Facebook/Meta API. Nếu adapter chưa cấu hình, màn hình sẽ báo chưa sẵn sàng; ảnh thật Meta sẽ cập nhật khi có `META_APP_ID`.
3. `needs_reconnect` nghĩa là token (khóa xác thực do Meta cấp) hoặc kết nối cần xác thực lại trước khi publish.

![Kết nối Meta](img/05-meta.png)

### 2. Import và phân quyền Page

1. Mở **Pages**, import Page từ connection Meta, sau đó đặt nhóm/tag nếu cần.
2. Mở chi tiết Page để cấp grant cho thành viên.
3. `limited` nghĩa là Page thiếu quyền Meta; `disconnected` là kết nối không còn dùng được.

![Pages](img/06-pages.png)

## Nội dung

### 1. Tạo bài và media

1. Chọn **Nội dung > Tạo nội dung**, chọn bài chữ, ảnh, nhiều ảnh, link, video, reel hoặc story.
2. Kho media nhận jpg/png/webp/gif tối đa 15 MB và mp4/mov tối đa 1 GB; quota mặc định 20 GB/tổ chức.
3. `invalid` nghĩa là file không qua xử lý/kiểm tra định dạng; tải lại file đúng chuẩn.

![Tạo nội dung](img/07-content-new.png)
![Kho media](img/08-media.png)

### 2. Duyệt, version và variant

1. Editor tạo/sửa rồi **Gửi duyệt**; Manager/Owner/Admin có quyền approve sẽ **Duyệt** hoặc **Từ chối**.
2. **Version** là một lần sửa của nội dung; version đã duyệt được giữ để truy vết.
3. **Variant** là phiên bản nội dung riêng cho từng Page khi cần khác caption/media.

### Gợi ý caption bằng Grok

1. Mở **Nội dung → Tạo nội dung**, chọn thương hiệu, hoặc mở nội dung đã gắn thương hiệu để tạo version mới.
2. Bấm **Gợi ý bằng Grok**, nhập ý chính (10–1.000 ký tự), chọn giọng văn và độ dài.
3. Bỏ chọn **Dùng bài đã duyệt của brand làm mẫu** nếu không muốn gửi bài mẫu sang xAI. Tùy chọn này bị khóa với thương hiệu được cấu hình trong `AI_EXAMPLES_DISABLED_BRANDS`. Brief và tên thương hiệu vẫn được gửi khi dùng Grok thật.
4. Bấm **Tạo** để nhận ba bản nháp. Chọn **Dùng bản này** (xác nhận nếu đang có nội dung) hoặc **Chèn thêm**. Kiểm tra dữ kiện, chỉnh sửa rồi lưu hoặc gửi duyệt như bình thường; AI không tự lưu, duyệt hoặc đăng bài.

Giới hạn 20 lượt tạo mỗi giờ cho mỗi người dùng. Nếu không thấy nút, kiểm tra quyền tạo nội dung và cấu hình AI. Khi gặp 429, chờ hết thời gian giới hạn; nếu gặp 503, báo quản trị kiểm tra provider.

Quản trị: cấu hình `XAI_API_KEY` chỉ ở máy chủ. Có key và không chỉ định provider sẽ gọi Grok thật, kể cả môi trường development, có thể phát sinh chi phí. Dùng `AI_PROVIDER=fake` để thử không gọi xAI hoặc `AI_PROVIDER=off` để tắt. Không đưa thông tin mật vào brief.

## Chiến dịch & lịch đăng

### 1. Wizard 4 bước

1. Bước 1 đặt tên, thời gian và kiểu lịch; bước 2 chọn Page; bước 3 chọn nội dung đã duyệt.
2. Bước 4 **Tính preview** để xem số publication và xung đột trước khi **Generate**.
3. Publication là một lần đăng cụ thể của một nội dung lên một Page tại một thời điểm.

![Wizard chiến dịch](img/09-campaign.png)

### Đẩy chéo Page (tăng trưởng follower hợp lệ)

1. Mở **Chiến dịch > Tạo chiến dịch**, chọn kiểu **Đẩy chéo Page**, rồi chọn đúng một **Page mục tiêu** muốn tăng người theo dõi. Có thể ưu tiên các Page nguồn được hệ thống gợi ý dựa trên cùng brand/nhóm và dữ liệu người theo dõi.

![Chọn Page mục tiêu](img/17-cross-promo-target.png)

2. Chọn các **Page nguồn** thuộc tổ chức đang quản lý (khác Page mục tiêu), rồi chọn nội dung đã duyệt. Trong nội dung có thể sử dụng `{{target.name}}`, `{{target.mention}}` và `{{target.link}}` để hiển thị tên, mention và đường dẫn Page mục tiêu. Kiểm tra bản xem trước đã thay biến đúng trước khi tạo lịch đăng.

![Preview mention và link Page mục tiêu](img/18-cross-promo-preview.png)

3. **Generate** và theo dõi mục **Hiệu quả đẩy chéo** trên chiến dịch hoặc tab **Đẩy chéo** của Insights: so sánh follower ở thời điểm bắt đầu (T0), sau 7 ngày và sau 14 ngày với giai đoạn 14 ngày trước đó. Khi chưa có snapshot, chỉ số có thể hiển thị chưa có dữ liệu.

![Hiệu quả đẩy chéo Page](img/19-cross-promo-growth.png)

**Lưu ý:** Chỉ tối đa **1 bài/ngày cho mỗi Page nguồn hướng tới cùng Page mục tiêu**; không sử dụng tài khoản cá nhân để tự động follow/like, không tạo follower giả. Mention có thể phụ thuộc khả năng hiển thị của Facebook; hãy kiểm tra bài đăng thật. Tính năng này không chạy quảng cáo Page Likes và không tự động mời bạn bè.

### 2. Lịch tuần và xử lý lỗi

1. **Lịch đăng** hiển thị theo tuần; có thể lọc, mở chi tiết, hủy hoặc dời lịch nếu có quyền.
2. `failed_retryable` là lỗi có thể thử lại; xử lý nguyên nhân rồi retry/dời lịch.
3. `needs_review` là kết quả Meta chưa chắc chắn; kiểm tra Page trước khi dùng **Retry anyway**.
4. **Retry anyway** có rủi ro đăng trùng vì hệ thống cố đăng lại khi chưa xác nhận lần trước thành công hay chưa.

![Lịch đăng](img/10-publications.png)

## Insights & báo cáo

### 1. Đọc báo cáo

1. Chọn khoảng ngày; bật **So sánh kỳ trước** để xem Δ % so với khoảng thời gian liền trước.
2. Chuyển tab **Theo brand** hoặc **Theo nhóm** để xem tổng hợp; **Giảm mạnh** là cảnh báo cần chú ý.
3. Export chỉ chứa các Page người dùng có quyền xem/phân tích.

![Insights](img/11-insights.png)
![Tổng quan có cảnh báo Cần chú ý](img/15-overview-attention.png)

### 2. Báo cáo tuần Telegram

Owner/Admin vào **Thông báo**, cấu hình bot/Chat ID, bật sự kiện cần nhận và dùng **Gửi thử báo cáo tuần**. Báo cáo tuần dùng sự kiện `digest.weekly`.

![Thông báo Telegram](img/12-notifications.png)

## Thông báo & quản trị

### 1. Health, worker và outbox

1. Owner/Admin mở **Quản trị** để xem DB, Redis, Disk, Worker và queue.
2. **Worker** là tiến trình nền xử lý publish/media/thông báo; `Worker missing` nghĩa là heartbeat bị mất.
3. **Outbox** là hàng đợi bền trong DB; pending/stale tăng lâu cần kỹ thuật kiểm tra.

![Quản trị](img/13-admin.png)

### 2. Nhật ký và export audit

**Audit log** là nhật ký ai làm gì và khi nào. Owner/Admin lọc theo action/user/thời gian và dùng export CSV để lưu đối soát.

![Audit log](img/14-audit.png)

## Sự cố thường gặp

1. **Khóa đăng nhập 15 phút:** chờ hết thời gian, không thử liên tục.
2. **Mất app MFA:** Owner xác minh và reset MFA; người dùng thiết lập lại QR mới.
3. **Page limited:** kiểm tra quyền Meta và recheck/import lại Page.
4. **Token hết hạn / needs_reconnect:** Owner/Admin kết nối lại Meta.
5. **Media invalid:** kiểm tra đúng loại file/kích thước rồi tải lại.
6. **Publication needs_review:** kiểm tra Page/Meta trước; Retry anyway có thể đăng trùng.
7. **failed_retryable:** xử lý lỗi rồi retry hoặc dời lịch.
8. **Disk đầy/MEDIA_PATH lỗi:** dừng upload, vào Quản trị > Health và báo kỹ thuật.
9. **Worker missing:** tác vụ nền có thể đứng; báo kỹ thuật kiểm tra worker.
10. **Báo cáo Telegram không về:** kiểm tra channel bật, Chat ID, `digest.weekly`, thử gửi và xem log.
11. **429 Too Many Requests:** chờ theo `Retry-After` rồi thao tác lại.
12. **Outbox pending lâu:** xem Quản trị; nếu pending/stale không giảm thì báo kỹ thuật.

## Trợ giúp trong ứng dụng

Mở **Trợ giúp** để xem mục lục hướng dẫn và các câu hỏi thường gặp ngay trong PhoBo; nút tải Markdown luôn dùng chính tài liệu này làm nguồn.

![Trợ giúp PhoBo](img/16-help.png)

## Tạo lại ảnh tài liệu

Chạy `pnpm docs:capture` tại root. Script dùng fixture QA-01, viewport 1280×800, ghi tối đa 30 ảnh vào `docs/img` và fail nếu ảnh vượt 200 KB.
