Chưa áp dụng lên VPS TDH — chờ TGĐ chốt.

# Runbook deploy PhoBo production

Tài liệu này mô tả gói deploy đã chuẩn bị trong repo. Các lệnh dưới đây chỉ dùng khi có quyết định go-live chính thức; ticket OPS-02 không thực hiện SSH, đổi DNS hay triển khai lên máy production.

## 1. Yêu cầu máy chủ

- Linux x86_64/arm64 có Docker Engine **24+** và Docker Compose v2.
- Tối thiểu **2 vCPU, 4 GB RAM**; cần tăng RAM nếu chạy nhiều publication/video đồng thời.
- Disk phải đủ cho PostgreSQL, Redis AOF, image Docker, media và ít nhất một chu kỳ backup. Theo dõi riêng volume media vì video có thể tăng nhanh.
- Có `git`, `bash`, `openssl`; nếu chạy backup ở direct mode cần thêm `postgresql-client-16`, `rsync`, `python3`, `sha256sum`. Trên Debian/Ubuntu đặt `/usr/lib/postgresql/16/bin` ở đầu PATH. Nếu distro không cung cấp client 16, dùng [repo PGDG chính thức](https://www.postgresql.org/download/linux/ubuntu/) với codename tương ứng, như job deploy-kit. Backup kiểm tra cả `pg_dump` và `pg_restore` là major 16 trước khi tạo dump; production dùng client trong container PostgreSQL 16, restore-test dùng container `postgres:16-alpine`. Riêng `restore-test.sh` ưu tiên `rsync -a` nhưng tự fallback sang `cp -a` nếu máy không có `rsync`; `backup.sh` direct mode vẫn cần `rsync`.
- DNS/TLS chỉ cấu hình khi go-live. Dùng `<domain>` và `<VPS_HOST>` trong tài liệu/automation, không hardcode địa chỉ máy thật vào repo.

## 2. Chuẩn bị `.env.prod`

```bash
cp .env.prod.example .env.prod
chmod 600 .env.prod
```

Thay toàn bộ `REPLACE_*`. Sinh khóa mới ngay trên máy vận hành, không gửi khóa qua chat hoặc commit vào Git:

```bash
printf 'PHOBO_MASTER_KEYS=prod-2026-11:%s\n' "$(openssl rand -base64 32 | tr -d '\n')"
printf 'SESSION_SECRET=%s\n' "$(openssl rand -hex 32)"
```

Trước khi chạy compose, kiểm tra các cấu hình tĩnh có thể xác minh tự động:

```bash
pnpm go-live:check
```

Lệnh ưu tiên `.env.prod` nếu file tồn tại; nếu chưa có thì đọc `.env.prod.example` để chỉ ra các mục còn thiếu. Có thể chỉ định file mẫu bằng `pnpm go-live:check .env.prod.example`. Kết quả chỉ in trạng thái và tên biến cần sửa, không in giá trị secret.

Các giá trị bắt buộc cần kiểm tra trước khi chạy:

- `DATABASE_URL` trỏ tới service `postgres`; `REDIS_URL` trỏ tới service `redis`.
- `COOKIE_SECURE=true` trên HTTPS.
- `TRUST_PROXY=true` khi API đứng sau Caddy do mình quản lý. Nếu chạy API trực tiếp không qua proxy tin cậy thì để `false`.
- `MEDIA_PATH=/var/phobo/media`, worker dùng `FFPROBE_PATH=/usr/bin/ffprobe`.
- `META_REDIRECT_URI=https://<domain>/api/v1/meta/connect/callback` phải khớp **chính xác** URI đã khai báo trong Meta App.
- `SEED_OWNER_PASSWORD` là mật khẩu dùng một lần cho bước seed; đổi ngay sau lần đăng nhập đầu tiên và bật MFA cho Owner.

Không đưa `.env.prod`, `PHOBO_MASTER_KEYS`, `SESSION_SECRET`, `META_APP_SECRET`, token Meta hoặc mật khẩu DB vào image, log hay commit.

## 3. Deploy lần đầu

Từ root repo, checkout đúng commit/tag đã được duyệt rồi:

```bash
export PHOBO_VERSION="$(git rev-parse HEAD)"
./infra/phobo.sh build
docker compose -f infra/docker-compose.prod.yml --env-file .env.prod run --rm migrate pnpm db:seed
./infra/phobo.sh up
```

Sau khi các container ổn định:

1. Kiểm tra `docker compose -f infra/docker-compose.prod.yml --env-file .env.prod ps` và health của API/Web.
2. Đăng nhập Owner bằng mật khẩu seed, đổi mật khẩu ngay và hoàn tất TOTP MFA.
3. Kiểm tra Meta callback, page connection và quyền publish bằng account/test Page được phép.
4. Chạy backup đầu tiên rồi restore-test trước khi coi hệ thống sẵn sàng go-live:

```bash
./infra/phobo.sh backup
./infra/phobo.sh restore-test
```

### Hai cách dùng Caddy

**Máy trắng, để compose quản lý Caddy:** đặt `PHOBO_DOMAIN=<domain>` và `COMPOSE_PROFILES=caddy` trong `.env.prod`, sau đó chạy `./infra/phobo.sh up`. Caddy trong compose nhận 80/443, reverse proxy `/api/*` tới `api:3000` và phần còn lại tới `web`.

**Máy đã có Caddy chung:** không bật profile `caddy`. Compose chỉ publish API/Web lên loopback (`127.0.0.1:${PHOBO_API_HOST_PORT}` và `127.0.0.1:${PHOBO_WEB_HOST_PORT}`). Import `infra/caddy/phobo.site.caddy` vào Caddy hiện có, thay placeholder domain/port theo môi trường rồi validate/reload Caddy theo quy trình của máy đó. Không publish PostgreSQL hoặc Redis ra host.

## 4. Nâng cấp

Migrations production là forward-only theo nguyên tắc **expand → deploy → contract**. Với thay đổi schema có rủi ro, backup DB trước khi migrate.

```bash
git fetch --tags
git checkout <approved-tag-or-sha>
export PHOBO_VERSION="$(git rev-parse HEAD)"
./infra/phobo.sh build
./infra/phobo.sh backup
./infra/phobo.sh up
```

Không gộp migration phá tương thích với deploy application trong cùng một bước nếu bản app trước vẫn có thể chạy. Contract migration chỉ thực hiện sau khi code mới đã ổn định và không còn consumer cũ.

## 5. Rollback và restore dữ liệu

Rollback application thông thường là checkout tag/commit đã chạy tốt trước đó, build lại image và `up`; **không** tự động rollback migration đã deploy.

Chỉ restore DB khi migration/data thực sự hỏng và đã xác nhận mất dữ liệu hiện tại là chấp nhận được. Restore là thao tác phá hủy, phải có maintenance window và dump/manifest đã kiểm tra:

```bash
./infra/phobo.sh restore <path-to.dump> <media-snapshot-dir> --yes
```

`restore.sh` dừng API/worker trước khi restore, dùng `pg_restore --clean --if-exists`, khôi phục media nếu có, chạy migration forward rồi mới bật lại dịch vụ. Nếu restore lỗi, giữ API/worker dừng để operator kiểm tra. Sau restore phải chạy lại `restore-test` trên backup mới nhất và xác minh các bảng chính.

## 6. Xoay khóa `PHOBO_MASTER_KEYS`

1. Sinh kid/key mới và đặt **ở đầu** danh sách `PHOBO_MASTER_KEYS`, giữ key cũ phía sau.
2. Deploy env mới.
3. Chạy dry-run, apply, rồi dry-run lại:

```bash
pnpm --filter @phobo/database rotate-secrets --dry-run
pnpm --filter @phobo/database rotate-secrets --apply
pnpm --filter @phobo/database rotate-secrets --dry-run
```

4. Chỉ bỏ key cũ khi dry-run xác nhận `remaining=0` và đã có backup hợp lệ. Không log plaintext/ciphertext của secret.

## 7. Giám sát và backup

- API health: theo dõi Docker health và `GET /api/v1/admin/health` bằng session có quyền phù hợp; nếu không có session, `401` nghĩa là tiến trình HTTP vẫn sống (không phải kết quả health đầy đủ). Đăng nhập Owner để xem trạng thái chi tiết; `degraded/down` phải được điều tra.
- Monitor cảnh báo chạy trong API: chỉ chạy **1 API instance hoặc có Redis hoạt động** để dedup cảnh báo giữa các instance; khi Redis mất, fallback cục bộ có thể phát cảnh báo lặp.
- Worker: theo dõi heartbeat Redis và event `worker.heartbeat_missed`/`worker.heartbeat_restored`.
- Outbox: kiểm tra `/api/v1/admin/outbox` khi có job pending/stale bất thường.
- Disk: theo dõi volume `media_data`, PostgreSQL và Docker image/cache.
- Log: dùng `./infra/phobo.sh logs`; không bật log chứa token/body nhạy cảm.
- Backup: chạy `infra/backup/backup.sh` hàng ngày, giữ mặc định 14 ngày; kiểm tra `backups/last-ok` và `manifest.json`.
- Restore drill: chạy `infra/backup/restore-test.sh` hàng ngày. Test chỉ đạt khi SHA-256 dump, số file/byte media, SHA-256 tối đa 3 file mẫu media sau khôi phục và count của `organizations`, `users`, `facebook_pages`, `publications`, `audit_logs` khớp manifest.
- Có thể cài cron mẫu `infra/backup/crontab.example` sau khi go-live; Telegram alert chỉ bật nếu token/chat id được cấp qua env.

## 8. Checklist trước go-live

- [ ] `pnpm go-live:check` trả toàn bộ **ĐẠT** với `.env.prod` thật.
- [ ] `.env.prod` chmod 600, không còn `REPLACE_*`, không nằm trong Git.
- [ ] `NODE_ENV=production`, `COOKIE_SECURE=true`.
- [ ] `TRUST_PROXY=true` chỉ khi request đi qua Caddy tin cậy; không expose API trực tiếp ra Internet song song.
- [ ] PostgreSQL/Redis không có public host port; với Caddy ngoài compose thì API/Web chỉ bind `127.0.0.1`.
- [ ] `META_REDIRECT_URI` đúng domain production và Meta App đã cấu hình cùng URI.
- [ ] Owner đã đổi mật khẩu seed và bật MFA.
- [ ] Cấu hình `API_RATE_LIMIT_WRITE_PER_MIN`, `API_RATE_LIMIT_UPLOAD_PER_MIN`, `API_RATE_LIMIT_HEAVY_PER_MIN` phù hợp tải thật (không đặt 0 trên production); thử giới hạn 429/`Retry-After`.
- [ ] Dùng `curl -I https://<domain>/api/v1/admin/health` kiểm tra `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy` và HSTS khi HTTPS.
- [ ] `docker compose ... config` hợp lệ; image API/worker/web build thành công.
- [ ] Health API/Web ổn định, worker heartbeat có, outbox không backlog bất thường.
- [ ] Backup đầu tiên thành công, `manifest.json` hợp lệ và `restore-test.sh` **pass**.
- [ ] Restore-test đã đối chiếu số file, tổng byte và SHA-256 của 3 media mẫu sau khi khôi phục; nếu chưa đủ 3 media thật, tạo 3 fixture trên môi trường kiểm thử trước khi go-live.
- [ ] Đã thử test âm restore-test bằng manifest count sai và xác nhận script **fail**.
- [ ] Có tag/commit rollback được ghi lại trước khi mở traffic.
