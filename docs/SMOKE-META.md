# Smoke Meta sau khi có credential (15 phút)

Điều kiện: đã hoàn tất [`META-APP-SETUP.md`](./META-APP-SETUP.md), dùng **Page test** do tài khoản app-role quản lý, `META_GRAPH_VERSION=v26.0`, API/worker đã restart. Không ghi token/App Secret vào ảnh chụp, log hay ticket.

## Luồng bắt buộc 15 phút

| Bước                   | Thao tác                                                                                      | Kỳ vọng thấy gì                                                                                       | Nếu lỗi / cleanup                                                                                                                                  |
| ---------------------- | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Connect + OAuth     | Mở `/meta/connections` → **Kết nối Meta** → chấp thuận đúng permission.                       | OAuth quay về PhoBo, hiện kết nối `active`.                                                           | Xem lỗi trên `/meta/connections`, API log theo operation; kiểm callback/permission theo setup. Nếu dùng nhầm tài khoản, revoke kết nối và làm lại. |
| 2. Import 1 Page       | Trong kết nối vừa tạo → **Chọn Page** → import đúng 1 Page test.                              | Page xuất hiện trong PhoBo với capability publish/insights phù hợp.                                   | Kiểm role Page + `pages_show_list`/`pages_read_engagement`; chỉ xóa/revoke dữ liệu test nếu cần làm lại.                                           |
| 3. Publish text        | Tạo 1 publication text ngắn cho Page test và cho chạy ngay.                                   | Trạng thái publication thành công; bài xuất hiện đúng Page, permalink mở được.                        | Nếu lỗi xem job/publication log; xóa bài smoke trên Facebook sau khi ghi nhận kết quả.                                                             |
| 4. Cross-promo mention | Tạo 1 bài `cross_promo` có `{{target.mention}}` tới Page test đích.                           | Bài đăng thành công và mention/tag hiển thị đúng trên Facebook.                                       | Nếu mention không render đúng, giữ evidence của publication/payload đã freeze rồi xóa bài smoke; chưa coi smoke đạt.                               |
| 5. Insights/snapshot   | Chạy sync insights cho Page vừa import, rồi mở `/insights`.                                   | Có snapshot follower và metric hỗ trợ cho Page; sync run không báo lỗi permission.                    | Kiểm `read_insights`, `pages_read_engagement`, worker/job log. Không chỉnh dữ liệu DB để làm xanh smoke.                                           |
| 6. Audit/log           | Mở `/audit`, lọc các thao tác Meta vừa chạy; đối chiếu API/worker log theo operation nếu cần. | Có audit cho hành động người dùng; **không có access token, App Secret, OAuth code** trong audit/log. | Nếu thấy secret/token, dừng nghiệm thu và xử lý leak trước khi tiếp tục.                                                                           |

## Regression tùy chọn ngoài 15 phút

Chạy thêm khi có thời gian hoặc trước khi đổi `META_GRAPH_VERSION`:

| Kiểm tra   | Kỳ vọng                                                                                                                 | Cleanup                                                     |
| ---------- | ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Photo      | Đăng 1 ảnh thành công, permalink đúng Page.                                                                             | Xóa bài/media smoke sau kiểm tra.                           |
| Video/Reel | Upload/publish video nhỏ thành công, trạng thái xử lý hoàn tất.                                                         | Xóa video/Reel smoke sau kiểm tra.                          |
| Reconnect  | Làm token của **kết nối test** mất hiệu lực rồi refresh/sync; PhoBo báo cần reconnect và OAuth lại phục hồi connection. | Chỉ dùng connection test; reconnect lại trước khi kết thúc. |
| Revoke     | Thu hồi connection trên `/meta/connections`; Page đã import vẫn được giữ đúng thiết kế.                                 | Tạo lại connection nếu môi trường test còn cần dùng.        |

Sau smoke, xóa các bài/media test trên Facebook, giữ connection test chỉ khi còn cần kiểm tra tiếp. Chỉ đổi các dòng Meta trong [`BAN-GIAO-CHECKLIST.md`](./BAN-GIAO-CHECKLIST.md) từ **Chờ** sang **Đạt** khi các bước bắt buộc ở trên đã đạt trên môi trường thật.

## Smoke 13/11/2026 — lỗi đã gặp và nhận biết qua log

- `import-pages` trả 502 dù `/me/accounts` trả đủ Page: nguyên nhân cũ là lấy `tasks` bằng `GET /me?fields=tasks` với Page token. Capability phải lấy trực tiếp từ `tasks` của từng Page ở `/me/accounts`: `CREATE_CONTENT` => `canPublish`, `MODERATE` => `canManageEngagement`, `ANALYZE` => `canReadInsights`.
- Log `warn` Meta cần có `operation`, `httpStatus`, `code`, `error_subcode`, `type`, `fbtrace_id` và `message` đã redact. Không ghi access token, App Secret hoặc `appsecret_proof`; đối chiếu `fbtrace_id` khi làm việc với Meta.
- OAuth callback trả về `localhost:3000/meta/connections` gây 404 nếu frontend chạy riêng `:5173`: đặt `WEB_PUBLIC_URL=http://localhost:5173` trong env API ở dev; bỏ biến này trong triển khai Caddy cùng origin để giữ redirect tương đối.
- `insights_sync` không được enqueue hay gọi Meta cho Page có provider id `seed-*` hoặc connection không active. Kiểm tra log worker sau cron để xác nhận không còn lỗi token giả.
- Smoke lại với Meta thật thuộc trách nhiệm Claude sau khi merge; test trong PR chỉ dùng fake adapter, không gửi request thật.
- Cron `insights_sync` 14/11 trả `#100 The value must be a valid insights metric` cho 6 Page: `followers_count` là Page field (`GET /{page}?fields=followers_count`), không được gửi vào `/{page}/insights`. Adapter tách từng metric khi Meta từ chối batch, lưu metric còn hợp lệ và đánh dấu run `ok` kèm cảnh báo `PARTIAL_METRICS` (schema hiện tại không có trạng thái partial).
