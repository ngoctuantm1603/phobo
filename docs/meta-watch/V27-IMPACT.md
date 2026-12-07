# Đánh giá ảnh hưởng Meta Graph API v27.0

- **Ngày đánh giá:** 07/11/2026
- **PhoBo hiện tại:** `META_GRAPH_VERSION=v26.0`
- **Phiên bản mới nhất Meta công bố:** v27.0
  **Kết luận:** chưa thấy breaking change v27.0 chạm trực tiếp các endpoint/field PhoBo đang dùng, nhưng **chưa nâng default**. Giữ v26.0 cho tới khi test double v27 xanh và smoke thật hoàn tất.

## Nguồn chính thức đã đối chiếu

- [Meta — Introducing Graph API v27.0 and Marketing API v27.0 (04/11/2026)](https://developers.facebook.com/blog/post/2026/11/04/introducing-graph-api-v27-and-marketing-api-v27/)
- [Meta Graph API Changelog](https://developers.facebook.com/docs/graph-api/changelog/)
- [Meta Graph API Versions](https://developers.facebook.com/docs/graph-api/changelog/versions/)
- Snapshot repo: [`graph-api-changelog.md`](./graph-api-changelog.md), [`graph-api-versions.md`](./graph-api-versions.md), [`state.json`](./state.json). Snapshot ngày 07/11/2026 ghi nhận `latestVersion=v27.0` trong state watcher.

## Đối chiếu endpoint PhoBo

Các endpoint được lấy từ `packages/meta-adapter/src/graph.ts`; kết luận dưới đây chỉ nói về thay đổi v27 được Meta công bố tại thời điểm đánh giá.

| Endpoint/field PhoBo dùng                  | Mục đích                                                  | Ảnh hưởng v27.0 đã thấy                                                                                                                                                                                                                                                                   | Quyết định                                                                        |
| ------------------------------------------ | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `/oauth/access_token`                      | Đổi authorization code → user token, đổi long-lived token | Không thấy breaking change v27 được công bố cho flow này.                                                                                                                                                                                                                                 | Test lại bằng URL v27; giữ v26 cho smoke đầu tiên.                                |
| `/me/accounts`                             | Liệt kê Page + Page token/tasks                           | Không thấy breaking change v27 được công bố.                                                                                                                                                                                                                                              | Test fixture v27 và smoke import Page.                                            |
| `/{page}` (`followers_count`)              | Snapshot follower                                         | Không thấy breaking change v27 được công bố cho field này.                                                                                                                                                                                                                                | Test fixture + smoke snapshot.                                                    |
| `/{page}/feed`                             | Đăng text/link                                            | Không thấy breaking change cho create post. v27 bổ sung metadata/khả năng khai báo AI cho trường hợp liên quan nội dung AI/chỉnh sửa; PhoBo hiện không có flow sửa existing Page post.                                                                                                    | Publish text/cross-promo trong smoke.                                             |
| `/{page}/photos`                           | Upload/publish ảnh                                        | Không thấy breaking change v27 được công bố.                                                                                                                                                                                                                                              | Test fixture + smoke 1 ảnh.                                                       |
| `/{page}/videos` và resumable video upload | Upload/publish video/Reel                                 | Không thấy breaking change v27 được công bố với flow PhoBo đang gọi.                                                                                                                                                                                                                      | Test fixture + smoke video/Reel.                                                  |
| `/{page}/published_posts`                  | Reconcile/list bài đã đăng                                | Không thấy breaking change v27 được công bố.                                                                                                                                                                                                                                              | Test fixture reconcile.                                                           |
| `/{page}/insights`                         | Follower/engagement/media metrics                         | Meta có thay đổi/deprecation một số video metric ngoài bộ PhoBo đang map; PhoBo không dùng `total_video_consumption_rate`. Không thấy breaking change với `followers_count`, `page_post_engagements`, `page_media_view`, `page_total_media_view_unique` trong release notes đã đối chiếu. | Test đúng 4 metric hiện tại + smoke sync.                                         |
| `/{object}/comments`                       | Tạo comment/engagement Phase 2                            | Không thấy breaking change v27 được công bố.                                                                                                                                                                                                                                              | Test fixture; smoke khi Phase 2 bật.                                              |
| `/debug_token`                             | Token diagnostics                                         | **PhoBo hiện không gọi endpoint này**.                                                                                                                                                                                                                                                    | Không có runtime dependency để migrate; nếu thêm sau này phải version/test riêng. |

## Thay đổi v27 cần rà nhưng hiện không chạm PhoBo

Release v27 siết/bỏ các kiểu request legacy như multi-ID (`ids`), `date_format`, HTTP method override qua tham số `method`, field alias, JSONP callback và async batch đối với các trường hợp Meta nêu trong release. Adapter PhoBo hiện không tạo các dạng request này.

Các thay đổi Marketing API/Catalog/Ads không nằm trong adapter Pages hiện tại nên không tạo migration code cho DOCS-02. Nếu PhoBo thêm Marketing API sau này phải đánh giá như một integration riêng.

## Checklist giả lập v27 trước khi chạm Meta thật

- [ ] `META_GRAPH_VERSION` mặc định không khai báo vẫn tạo URL `v26.0`.
- [ ] `META_GRAPH_VERSION=v27.0` tạo OAuth/Graph URL mang `/v27.0/` mà không sửa code.
- [ ] Fixture exchange token + `/me/accounts` chạy với v27.
- [ ] Fixture publish `/feed`, `/photos`, `/videos` và reconcile `/published_posts` chạy với v27.
- [ ] Fixture insights chỉ gửi 3 metric Insights; followers_count lấy riêng từ Page node.
- [ ] Fixture comments Phase 2 chạy với v27 khi capability được bật.
- [ ] Error classification, rate-limit telemetry và redaction token/secret không phụ thuộc version.
- [ ] Không có request thật tới Meta trong unit/focused test của ticket này.

Sau khi các test trên xanh, đổi **chỉ cấu hình môi trường smoke** sang `META_GRAPH_VERSION=v27.0`, chạy [`../SMOKE-META.md`](../SMOKE-META.md), rồi mới mở ticket riêng để cân nhắc đổi default khỏi v26.0. Nếu bất kỳ endpoint/field nào khác với fixture hoặc release notes, rollback env về `v26.0` và ghi chính xác request/response đã redacted trước khi sửa adapter.

## Rà lại INSIGHTS-FIX-01 (07/12/2026)

- [Meta Page Insights reference](https://developers.facebook.com/docs/graph-api/reference/insights/) liệt kê page_post_engagements, page_media_view, page_total_media_view_unique với period day. Giữ mapping; page_post_engagements có dấu sao deprecation, cần smoke theo phiên bản và Page thực tế. Không giả định mọi metric đều được hỗ trợ. followers_count là Page field. Fallback từng metric bị từ chối #100, ghi warning; không gọi Meta thật trong test.
