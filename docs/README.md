# PhoBo — Core Web (TDH)

Monorepo pnpm. Kiến trúc/schema/API đã freeze tại `TDH_Company/PhoBo-Research/02-PRODUCT/*-v0.2.md` (repo research, không phụ thuộc runtime).

## Chạy local

```bash
pnpm install
cp .env.example .env            # sửa DATABASE_URL / REDIS_URL / PHOBO_MASTER_KEYS
docker compose -f infra/docker-compose.dev.yml up -d   # hoặc PostgreSQL 16 + Redis 7 cài sẵn
pnpm db:generate
pnpm --filter @phobo/database migrate:dev   # lần đầu; production dùng db:migrate (deploy, forward-only)
pnpm db:seed
pnpm dev:api        # http://localhost:3000/api/v1/admin/health
pnpm dev:worker
pnpm dev:web        # http://localhost:5173
```

## Kiểm tra trước khi mở PR

```bash
pnpm format:check && pnpm lint && pnpm typecheck && pnpm test && pnpm test:integration && pnpm build
```

Integration test dùng fixture riêng trên PostgreSQL local. `admin.e2e.test.ts` đặt outbox fixture ở mốc thời gian tương lai và chỉ dịch clock trong process test khi đọc pending/stale; worker local dùng đồng hồ thật nên không thể claim/watchdog các dòng này và không làm sai số. Không cần tắt worker trước khi chạy integration.

## Kiểm thử đầu-cuối (QA-01)

Playwright kiểm tra 6 luồng trên trình duyệt thật: đăng nhập/MFA và phân quyền, nội dung và media, chiến dịch, lịch đăng, tổ chức/Page, thông báo và quản trị. Bộ test dùng tài khoản fixture riêng và dữ liệu có prefix `E2E-`; không kết nối Meta thật.

Trước khi chạy, cần PostgreSQL 16, Redis 7, file `.env` ở thư mục gốc với `DATABASE_URL`, `REDIS_URL`, `PHOBO_MASTER_KEYS`, `SESSION_SECRET`, `SEED_OWNER_PASSWORD` hợp lệ. Sau khi cài dependencies và chuẩn bị DB, chạy:

```bash
pnpm install
pnpm --filter @phobo/web-e2e exec playwright install chromium
pnpm db:generate
pnpm db:migrate
pnpm db:seed
pnpm build
pnpm e2e
```

Dùng `pnpm e2e:ui` để mở giao diện Playwright. Playwright dùng một worker để giữ thứ tự thao tác DB; khi lỗi, trace/screenshot/video được giữ trong `apps/web-e2e/test-results` và báo cáo HTML trong `apps/web-e2e/playwright-report`. Job `e2e` của GitHub Actions chạy sau `ci`, tự khởi tạo PostgreSQL/Redis, migrate/seed và tải báo cáo khi test lỗi.

Để kiểm tra độ ổn định khi khởi động nguội (QA-02), chạy `pnpm build` rồi ngay lập tức `pnpm e2e:repeat` (mặc định 5 lượt; `pnpm e2e:repeat 2` chạy 2 lượt). Lệnh chạy tuần tự cùng bộ Playwright, dừng ở lượt đỏ đầu tiên và in kết quả PASS/FAIL từng lượt; không rebuild giữa các lượt. Global setup warm-up API health và trang `/login` trước khi chạy spec; fixture `login()` đợi một trong các đích hợp lệ (MFA setup, MFA challenge hoặc tổng quan). CI thường vẫn chỉ chạy một lượt.

## Ứng dụng web nội bộ — WEB-01

## Báo cáo Insights (WEB-04)

Mở `/insights`, chọn Page/brand/nhóm, khoảng ngày (tối đa 90 ngày khi bật so sánh), metric và bấm **Áp dụng bộ lọc**. Bật **So sánh kỳ trước** để xem giá trị kỳ hiện tại, giá trị của kỳ liền trước có cùng số ngày, biểu đồ kỳ trước nét đứt và **Δ %**. Công thức `Δ % = (kỳ này - kỳ trước) / |kỳ trước| × 100`; khi kỳ trước bằng 0 hoặc không có dữ liệu, hiện `—` thay vì suy diễn phần trăm. Màu xanh/mũi tên lên biểu thị tăng, màu đỏ/mũi tên xuống biểu thị giảm.

Tab **Theo brand** và **Theo nhóm** tổng hợp số Page, tổng metric, followers, phần trăm thay đổi, top Page tăng/giảm trong phạm vi Page tài khoản có quyền xem. Bấm **Xuất CSV bảng tổng hợp** để tải đúng bảng đã lọc, sắp xếp; ô bắt đầu bằng dấu `=`, `+`, `-`, `@` được bảo vệ khỏi thực thi công thức CSV.

Badge **Giảm mạnh** xuất hiện khi metric trong ngày giảm ít nhất 30% so với trung bình bảy ngày trước (ngưỡng API `INSIGHTS_DROP_PCT`, mặc định 30) hoặc followers giảm. Trang **Tổng quan** hiển thị mục **Cần chú ý** nếu có Page bất thường. Mục lịch sử sync cho biết lỗi Meta bằng tiếng Việt và cho phép **Đồng bộ lại** một Page lỗi.

Nếu bật Telegram, có thể chọn sự kiện `digest.weekly` để nhận báo cáo tổng hợp mỗi **thứ Hai** vào giờ báo cáo của tổ chức (`daily_report_hour`, theo múi giờ tổ chức). Báo cáo bao gồm followers và biến động tuần, các Page tăng/giảm, bài đăng thành công/thất bại và Page cần kết nối lại. Màn **Thông báo** có nút **Gửi thử báo cáo tuần** cho quản trị viên; việc gửi thử sử dụng cấu hình Telegram của tổ chức.

- Chạy `pnpm dev:web`, mở `http://localhost:5173`. Router ở `apps/web/src/app/router.tsx`, layout và sidebar ở `app/layout/AppShell.tsx`; route chính tải theo `React.lazy`.
- Màn hình đặt tại `apps/web/src/features/<feature>/*Screen.tsx`; khi thêm màn hình, khai báo lazy route và kiểm tra quyền của `@phobo/permissions` qua `useAuth().can(action)`. Các màn hình chuyển từ `App.tsx` được tách theo nhóm feature; không thêm endpoint mới.
- API gọi qua `apps/web/src/lib/api.ts`: `api<T>('/endpoint')` trả dữ liệu có kiểu hoặc ném `ApiError` (`code/status/message/details`). Các màn hình cũ dùng `apiFetch` tương thích Response để giữ nguyên luồng hiện có; cả hai cùng gắn cookie session và CSRF cho request ghi, xử lý đăng nhập/MFA/429 chung.
- `AuthProvider` trong `lib/auth.tsx` tải `/auth/me`, có `refresh()`, và lọc sidebar theo role. Quyền grant của từng Page luôn được kiểm tra lại tại API (sidebar chỉ xét role).
- `components/ui.tsx` có Button/Input/Select/Badge/ConfirmDialog/CursorTable/EmptyState/ErrorState/Skeleton; `components/Toast.tsx` nhận sự kiện `phobo:toast`.
- Kiểm thử `pnpm --filter @phobo/web test` (Vitest/jsdom + Testing Library) bao gồm CSRF, lỗi API, redirect 401/MFA, phân quyền và sidebar. `pnpm test` gốc cũng chạy bộ web.

## Deploy production

Runbook production, Caddy, backup/restore và rollback: [`docs/DEPLOY.md`](./DEPLOY.md). OPS-02 chỉ chuẩn bị gói deploy trong repo; chưa áp dụng lên VPS TDH cho tới khi TGĐ chốt.

## Ranh giới (lint enforce)

- Chỉ `packages/database` import `@prisma/client`; không `$queryRaw/$executeRaw` ngoài `packages/database/src/tooling`.
- `apps/web` chỉ gọi `/api/v1`; không import `database`, `meta-adapter`, `storage`.
- Mọi call Meta đi qua `packages/meta-adapter`; literal `facebook.com` ở nơi khác → lint fail.
- Truy cập DB qua `createTenantClient(ctx)` với `TenantContext`; job hệ thống dùng `createSystemClient(reason)`.

### RBAC đọc — API-BOUNDARIES v0.2.1 revision

| Action         | Owner | Admin | Manager | Editor | Operator | Viewer |
| -------------- | ----- | ----- | ------- | ------ | -------- | ------ |
| `brand.view`   | ✓     | ✓     | ✓       | ✓      | ✓        | ✓      |
| `member.view`  | ✓     | ✓     | ✓       | ✓      | –        | –      |
| `content.view` | ✓     | ✓     | ✓       | ✓      | ✓        | ✓      |
| `media.view`   | ✓     | ✓     | ✓       | ✓      | ✓        | ✓      |

`GET /org/members` che email thành `a***@domain` cho Manager/Editor (giữ ký tự đầu, thay phần còn lại trước `@` bằng `***`); Owner/Admin thấy email đầy đủ. Không dựa vào email đã che để đối chiếu tài khoản hoặc liên hệ thành viên. Quyền ghi giữ nguyên theo ma trận cũ. Chi tiết xem `02-PRODUCT/API-BOUNDARIES-v0.2.1-REVISION.md` trong repo research.

## Convention code (bắt buộc)

- NestJS DI: luôn `@Inject(Token)` tường minh ở constructor (`constructor(@Inject(HealthService) private readonly health: HealthService)`), vì tsx/vitest (esbuild) không emit decorator metadata — thiếu sẽ nhận `undefined` lúc test/dev.
- Import workspace package qua tên `@phobo/*`; dev/test resolve từ `src` (`customConditions: ["development"]`), CI build ra `dist`.
- `.env` chỉ ở root; script trong package dùng `dotenv -e ../../.env --`. Seed cần `SEED_OWNER_PASSWORD`; không bao giờ log secret.
- Lỗi 5xx chỉ log qua pino của Fastify (`request.log`) sau khi `redactString`; không `new Logger()` tự do cho lỗi.
- `import { Redis } from 'ioredis'` (named import) dưới NodeNext ESM.
- Session AUTH: cookie `phobo_sid` httpOnly, `phobo_csrf` double-submit; `SESSION_TTL_HOURS` mặc định 12. `COOKIE_SECURE` mặc định bật khi `NODE_ENV=production`. `SESSION_SECRET` chưa dùng để hash session token; token 256-bit random chỉ lưu SHA-256 trong DB.

## Truy cập DB (DB-01)

- Module nghiệp vụ **không** cầm Prisma client; chỉ dùng repository trong `@phobo/database` với `TenantContext` (từ session) hoặc `SystemContext(reason)`.
- Ghi nhiều bảng phải cùng transaction: `withTenantTx(ctx, async (tx) => { new AuditLogRepository(ctx, tx).append(...); new JobOutboxRepository(ctx, tx).enqueue(...); })`.
- Không nested relation write (`user: { connect }`): extension ném `TenantViolationError`; truyền scalar FK và để repository kiểm tra tenant.
- `audit_logs`, `domain_events` append-only (trigger DB). Raw query chỉ trong `packages/database/src/tooling/`.
- Test isolation: `import { createTestOrgs, expectTenantIsolation } from '@phobo/database/testing'` — mỗi repository mới phải có 1 case qua harness.

## Quy trình

- 1 ticket = 1 nhánh = 1 PR (`feat/DB-00-...`). CI phải xanh. Claude merge; PR kiến trúc do Claude viết cần Codex review chéo.

## Kiểm tra sẵn sàng go-live

Chạy `pnpm go-live:check` từ root repo trước khi deploy. Script ưu tiên `.env.prod`, kiểm các cờ production, HTTPS callback, độ dài `PHOBO_MASTER_KEYS`, placeholder, rate limit và image `phobo-migrate`; kết quả chỉ in trạng thái/tên biến, không in secret. Nếu chưa có `.env.prod`, script đọc `.env.prod.example` và sẽ trả mã lỗi cho đến khi các giá trị mẫu/thiếu được thay thế.

## Secret encryption / key rotation (SEC-01)

- Tạo khóa 32 byte base64, ví dụ PowerShell: `[Convert]::ToBase64String((1..32 | ForEach-Object { Get-Random -Maximum 256 }))`.
- `PHOBO_MASTER_KEYS` theo thứ tự mới → cũ, ví dụ `2026-11:<base64-new>,2026-10:<base64-old>`. **Kid đầu tiên là active key**.
- Secret gắn resource phải dùng AAD ổn định dạng `<resourceType>:<resourceId>:<capability>`; DB chỉ lưu `enc:v1:<kid>:<iv>:<tag>:<ct>`.
- Rotate an toàn: thêm kid mới lên đầu → `pnpm --filter @phobo/database rotate-secrets --dry-run` → `pnpm --filter @phobo/database rotate-secrets --apply` → chạy dry-run lại đến khi `remaining=0` → mới bỏ kid cũ khỏi env.
- CLI chỉ log số dòng, không log plaintext/ciphertext. Mỗi cột `*_enc` mới phải đăng ký trong `SECRET_COLUMNS` của `packages/database/src/tooling/rotate-secrets.ts`.
- Migration forward-only (`prisma migrate deploy`), expand → deploy → contract; backup trước migration nguy hiểm.

## Meta Graph adapter (META-ADAPTER-01)

- Runtime dùng `createMetaAdapter(env, options)` từ `@phobo/meta-adapter`; cần `META_APP_ID`, `META_APP_SECRET`, tùy chọn `META_GRAPH_VERSION` (mặc định `v26.0`).
- OAuth URL phải tạo qua `adapter.buildAuthorizeUrl(...)`; code exchange tự đổi sang long-lived token và đọc scopes đã grant.
- Mọi Graph call đi qua adapter; token đặt trong `Authorization: Bearer`, telemetry chỉ log operation/page/status/latency/usage, không log URL/body/token.
- Upload ảnh nhận bytes qua `MetaAdapterOptions.loadMedia(storageKey)` để package adapter không phụ thuộc `packages/storage`; PUBLISH-01 chịu trách nhiệm kiểm tra SHA-256 trước khi gọi adapter.
- Test/integration không gọi Meta thật: `import { FakeMetaAdapter } from '@phobo/meta-adapter/testing'`; fake hỗ trợ page in-memory, cursor, `failNext(op, kind)` và `callCount(op)`.
- Changelog/version của Meta được watcher tuần kiểm tra tự động; snapshot, quy tắc mở issue và cảnh báo `< 90 ngày` xem [`docs/META-API-WATCH.md`](./META-API-WATCH.md).

## Viết processor (OUTBOX-01)

- Dang ky handler bang registerProcessor(kind, handler) trong worker bootstrap. Handler nhan OutboxJob va ProcessorContext.
- Job co the chay lai sau crash: handler bat buoc doc trang thai aggregate hien tai truoc khi side effect va no-op neu trang thai da hoan tat.
- Framework khong tu retry (attempts=1). Nghiep vu muon retry phai ghi outbox moi theo state machine/generation cua ticket nghiep vu.
- Secret chi reveal qua ctx.secrets; Meta chi goi qua ctx.adapter; media qua ctx.storage. Khong log payload/token.
- Dispatcher claim DB truoc, add BullMQ bang jobId kind:aggregateId:generation, roi ack DB. Watchdog tha claim qua stale window; removeOnComplete.age phai lon hon stale window de Redis con nho jobId khi re-dispatch.

## Publication scheduling (PUBLISH-01)

- Dashboard: `/publications`, chi tiết gồm attempts, trạng thái và seed comments. Chỉ lên lịch content đã duyệt đúng current version, page active + can_publish.
- Scheduler kiểm tra flag `publishing_enabled` theo organization và chỉ claim bài đến hạn. `scheduled → queued` phải atomically enqueue job trong cùng DB transaction; nhiều scheduler không được tạo job trùng.
- Processor `publish` kiểm tra SHA-256 media trước Graph call; `SENT_UNKNOWN` chỉ reconcile đọc bài, không tự đăng lại. `needs_review` yêu cầu người vận hành kiểm tra Page trước khi bấm **Retry anyway** vì có nguy cơ đăng trùng.
- Publication attempts append-only. Không đưa token, full body hoặc secret vào audit, event hay attempt summary.
- MEDIA_IN_USE: không xóa được asset còn tham chiếu trong content version/variant; orphan cleanup phải bỏ qua asset được tham chiếu.

## Cảnh báo Telegram (NOTIF-02)

- Mở `/notifications` bằng tài khoản Owner/Admin, nhập token bot. Gửi một tin nhắn bất kỳ tới bot trên Telegram và chọn **Tự động lấy chat id**; chọn cuộc trò chuyện phát hiện được rồi lưu cấu hình.
- Bật các loại cảnh báo cần nhận trong bảng sự kiện tiếng Việt. Có thể chọn giờ gửi báo cáo hoạt động 24 giờ qua (00:00–23:00 theo múi giờ tổ chức, mặc định Asia/Ho_Chi_Minh) hoặc **Tắt báo cáo ngày**.
- Lịch sử thông báo hỗ trợ lọc theo loại sự kiện/trạng thái. Owner/Admin có thể bấm **Gửi lại** trên dòng lỗi. Không đưa bot token, nội dung tin nhắn hoặc Chat ID đầy đủ vào nhật ký.
- Cảnh báo tự động gồm worker mất/kết nối lại, nhiều job lỗi trong giờ (`ALERT_JOB_FAILURES_PER_HOUR`, mặc định 10), outbox quá hạn (`ALERT_OUTBOX_BACKLOG_COUNT`, mặc định 50; `ALERT_OUTBOX_BACKLOG_MIN`, mặc định 10 phút), dung lượng media thấp/phục hồi, thay đổi quyền Page, lỗi đăng bài và chiến dịch hoàn tất.

## Retention

- Media soft-delete quá **7 ngày** được dọn file storage và xóa cứng bản ghi nếu không còn tham chiếu từ content version/variant. Worker chỉ xóa file của asset đủ điều kiện; lỗi storage cần được giám sát vận hành.
- Domain events lưu **90 ngày**, notification deliveries lưu **30 ngày**; job outbox đã dispatch dọn sau 7 ngày. Lịch chạy maintenance thuộc worker.
- **Worker cần Redis** để nhận job BullMQ, dispatch, scheduling và retention. Môi trường dev **không có Redis chỉ chạy API** (`pnpm dev:api`), không khởi chạy worker; không xem test Redis bị skip là đã được kiểm thử.

## MFA TOTP (AUTH-02)

- Tài khoản owner seed `owner@tdh.local` không bật MFA sẵn. Sau lần đăng nhập đầu tiên, các API được bảo vệ trả `403 MFA_REQUIRED` cho đến khi người dùng hoàn thành `/auth/mfa/setup` và xác nhận mã TOTP.
- Owner/Admin bắt buộc dùng MFA. Sau khi MFA đã bật, lần đăng nhập tiếp theo phải hoàn thành bước nhập mã tại `/auth/mfa` trước khi nhận phiên đăng nhập đầy đủ.
- Ngưỡng chặn thử mã OTP và đăng nhập được cấu hình bằng `AUTH_RATE_LIMIT_MAX_FAILURES` (mặc định 5) và `AUTH_RATE_LIMIT_WINDOW_MIN` (mặc định 15). Không cấu hình tắt MFA ở môi trường production.

## Video, Reels and Stories (PUBLISH-02)

- Video và Reel yêu cầu đúng **một video ở trạng thái ready**. Story yêu cầu đúng **một video hoặc ảnh ở trạng thái ready**. Trước khi tải lên, worker kiểm tra SHA-256 của video bằng stream, đọc theo từng chunk thay vì giữ toàn bộ file trong RAM và cập nhật processing heartbeat sau mỗi chunk.
- Video dùng giao thức tải lên resumable của Meta Page. Reel và Story dạng video dùng chuỗi `start` / rupload / `finish`; Story dạng ảnh tải ảnh Page ở trạng thái unpublished trước rồi mới tạo Story. Khi bước finish thành công, publication được ghi là `published` ngay cả lúc Meta còn transcode; chưa lấy được permalink **không** đồng nghĩa đăng thất bại. Luồng lấy lại permalink không đăng lại nội dung.
- Ứng dụng giới hạn Reel tối đa **90 giây** khi biết duration, theo hợp đồng acceptance của PUBLISH-02. Để tương thích tốt, nên chuẩn bị MP4/H.264 dọc **9:16** với âm thanh AAC. Yêu cầu của API và luồng đăng native của Meta có thể thay đổi, nên trước production cần đối chiếu định dạng, độ phân giải, thời lượng, dung lượng và quyền API với tài liệu endpoint hiện hành của Meta. Giới hạn 90 giây của ứng dụng không phải giới hạn chung cho mọi video Facebook.
- Tài liệu tham khảo, kiểm tra ngày 06/11/2026: [Meta video publishing](https://developers.facebook.com/docs/video-api/guides/publishing/), [Meta Reels publishing](https://developers.facebook.com/docs/video-api/guides/reels-publishing/), [Page video_reels Graph reference](https://developers.facebook.com/docs/graph-api/reference/page/video_reels/), [Meta Page Stories](https://developers.facebook.com/docs/pages-api/posts/#stories), [Meta Facebook API Postman collection](https://www.postman.com/meta/facebook/documentation/r56bjfd/facebook-api) và [Meta 2025 native video changes](https://about.fb.com/news/2025/06/making-it-easier-create-videos-facebook/). Phiên bản Graph của adapter cấu hình qua `META_GRAPH_VERSION` (hiện mặc định v26.0).
- Smoke test với Meta thật đang chờ `META_APP_ID` / `META_APP_SECRET` hợp lệ và Page token được cấp quyền. Test tự động dùng FakeMetaAdapter và không đăng lên Page thật.
