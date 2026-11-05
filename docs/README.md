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

## Ranh giới (lint enforce)

- Chỉ `packages/database` import `@prisma/client`; không `$queryRaw/$executeRaw` ngoài `packages/database/src/tooling`.
- `apps/web` chỉ gọi `/api/v1`; không import `database`, `meta-adapter`, `storage`.
- Mọi call Meta đi qua `packages/meta-adapter`; literal `facebook.com` ở nơi khác → lint fail.
- Truy cập DB qua `createTenantClient(ctx)` với `TenantContext`; job hệ thống dùng `createSystemClient(reason)`.

## Convention code (bắt buộc)

- NestJS DI: luôn `@Inject(Token)` tường minh ở constructor (`constructor(@Inject(HealthService) private readonly health: HealthService)`), vì tsx/vitest (esbuild) không emit decorator metadata — thiếu sẽ nhận `undefined` lúc test/dev.
- Import workspace package qua tên `@phobo/*`; dev/test resolve từ `src` (`customConditions: ["development"]`), CI build ra `dist`.
- `.env` chỉ ở root; script trong package dùng `dotenv -e ../../.env --`. Seed cần `SEED_OWNER_PASSWORD`; không bao giờ log secret.
- Lỗi 5xx chỉ log qua pino của Fastify (`request.log`) sau khi `redactString`; không `new Logger()` tự do cho lỗi.
- `import { Redis } from 'ioredis'` (named import) dưới NodeNext ESM.

## Quy trình

- 1 ticket = 1 nhánh = 1 PR (`feat/DB-00-...`). CI phải xanh. Claude merge; PR kiến trúc do Claude viết cần Codex review chéo.
- Migration forward-only (`prisma migrate deploy`), expand → deploy → contract; backup trước migration nguy hiểm.
