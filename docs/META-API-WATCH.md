# Theo dõi Meta API tự động

PhoBo chạy `meta-watch` mỗi thứ Hai lúc **08:00 Asia/Ho_Chi_Minh** (01:00 UTC) để phát hiện thay đổi từ tài liệu công khai của Meta. Job không cần Meta access token và không tự sửa code theo changelog.

## Nguồn đang theo dõi

- [Graph API Changelog](https://developers.facebook.com/docs/graph-api/changelog/?locale=en_US)
- [Graph API Versions / Deprecation](https://developers.facebook.com/docs/graph-api/changelog/versions/?locale=en_US)
- [Marketing API Changelog](https://developers.facebook.com/docs/marketing-api/changelog/?locale=en_US)

`scripts/meta-watch.mjs` buộc `locale=en_US` và `Accept-Language: en-US` để snapshot không phụ thuộc vị trí runner, sau đó bỏ phần điều hướng/script/style, chuẩn hóa text rồi tính SHA-256. Snapshot nằm trong `docs/meta-watch/<slug>.md`; `docs/meta-watch/state.json` giữ hash, thời điểm snapshot và phiên bản Graph gần nhất phát hiện được. Nếu hai URL khác nhau trả cùng nội dung, watcher ghi warning `duplicate_source` và chỉ giữ một snapshot/hash để không tạo diff/issue trùng. Thời gian chỉ đổi khi snapshot hoặc metadata version thực sự đổi.

## Workflow và issue

Workflow `.github/workflows/meta-watch.yml` có `schedule` và `workflow_dispatch`.

- Không có diff: job kết thúc im lặng.
- Có diff: bot tạo/cập nhật nhánh `meta-watch/<yyyy-mm-dd>` và issue `Meta API thay đổi tuần <ISO week>`; lần khởi tạo dùng tiêu đề `Meta API watch khởi tạo tuần <ISO week>`. Issue chỉ chèn tối đa 200 dòng diff, kèm link nguồn và link compare `main...meta-watch/<date>`. Reviewer mở PR thủ công từ nhánh snapshot khi thay đổi là hợp lệ.
- Không tải được nguồn: job vẫn kết thúc xanh nhờ bước watcher `continue-on-error`; issue `meta-watch lỗi tải` được mở hoặc bổ sung comment để không tạo nhiều issue giống nhau.
- Watcher không tự tạo/merge PR và không sửa code ứng dụng theo thay đổi của Meta. Repo hiện không cho `GITHUB_TOKEN` tạo PR, nên workflow chỉ cần quyền `contents: write` + `issues: write`; reviewer đọc issue/compare rồi quyết định mở PR hoặc tạo ticket kỹ thuật.

## Cảnh báo hết hạn Graph API

Watcher đọc version mặc định từ `packages/meta-adapter/src/core.ts` (hoặc `META_GRAPH_VERSION` nếu workflow truyền biến này), tìm ngày hết hạn trong trang version và tính số ngày còn lại. Khi còn **dưới 90 ngày**, workflow mở một issue riêng `Graph API vX.Y sắp hết hạn`.

Sự kiện logic là `meta.version_warning` và đã có template tiếng Việt trong `@phobo/shared`. Workflow có thể gửi cảnh báo trực tiếp qua Telegram Bot API nếu repo cấu hình đủ hai secret:

- `META_WATCH_TELEGRAM_BOT_TOKEN`
- `META_WATCH_TELEGRAM_CHAT_ID`

Thiếu một trong hai secret thì chỉ mở issue. Telegram chỉ gửi khi issue warning được tạo mới, tránh lặp tin mỗi tuần.

## Chạy và kiểm tra local

```bash
node --test scripts/meta-watch.test.mjs
node scripts/meta-watch.mjs
```

Unit test dùng HTML fixture và fetch giả, không gọi mạng. Test xác nhận thay đổi attribute/khoảng trắng không đổi hash, so version/ngày hết hạn đúng, lần đầu tạo snapshot và lần hai cùng dữ liệu không tạo diff.

## Thêm nguồn

Thêm một phần tử vào `META_WATCH_SOURCES` trong `scripts/meta-watch.mjs` với `slug`, `title`, `url`. Chỉ dùng trang tài liệu Meta công khai; `slug` phải ổn định vì nó là tên file snapshot và khóa trong `state.json`. Sau đó thêm fixture tương ứng vào test nếu cấu trúc HTML mới khác các nguồn hiện có.
