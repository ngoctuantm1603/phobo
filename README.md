# PhoBo

PhoBo is a self-hostable workspace for Vietnamese businesses managing multiple Facebook Pages and brands. It brings content planning, approvals, publishing and reporting together through the Meta Graph API, with a Vietnamese-first interface.

## Features

- Manage organizations, brands and connected Pages with role-based access and MFA.
- Draft and review content, organize media, schedule campaigns and track publishing outcomes.
- Monitor Page insights and export reports.
- Receive operational notifications and review audit history.
- Generate Vietnamese caption drafts with Grok while retaining editorial control.

## Grok-powered captions

PhoBo integrates `grok-4.7` through the xAI API. Select a brand, enter a brief, choose a tone and length, and generate three draft captions. The assistant can use up to five approved posts as in-context examples of the brand's voice; this is not model training. Editors can opt out of sending examples per request, and administrators can disable examples for selected brands. Briefs and brand names still go to xAI when real generation is enabled.

The service checks brand access before generation, limits generation to 20 requests per user per hour, and records audit metadata rather than prompts or generated text. The editor selects, revises and approves the result; Grok never publishes automatically.

### Demo

The following captures use real Grok responses and three synthetic, locally seeded approved examples. No customer content or live Page data is used.

![Grok generates three caption drafts from a Vietnamese brief and three approved examples](docs/images/grok-three-drafts.png)

![The selected caption is applied to the editor without publishing](docs/images/grok-caption-applied.png)

![Grok caption workflow: enter a brief, generate three drafts, and apply one](docs/images/grok-caption-demo.gif)

## Architecture

| Component               | Technology                                          |
| ----------------------- | --------------------------------------------------- |
| API                     | NestJS / Fastify, tenant-scoped access              |
| Web                     | React / Vite                                        |
| Worker                  | Node.js, BullMQ, background publishing and insights |
| Database                | Prisma, PostgreSQL 16                               |
| Queue and rate limiting | Redis 7                                             |
| Integrations            | Meta Graph API and xAI adapter packages             |
| Workspace               | pnpm TypeScript monorepo                            |

## Quick start

Requirements: Node.js 22+, pnpm 10, Docker with Compose, PostgreSQL 16 and Redis 7.

```bash
pnpm install --frozen-lockfile
cp .env.example .env
docker compose -f infra/docker-compose.dev.yml up -d
pnpm db:generate
pnpm db:migrate
pnpm db:seed
pnpm build
```

Before migrating or seeding, set the local database and Redis URLs, encryption keys, session secret and seed owner password in `.env` according to `.env.example`. Use a disposable local database for development.

Run these in separate terminals:

```bash
pnpm dev:api
pnpm dev:worker
pnpm dev:web
```

Open http://localhost:5173 and sign in with the seeded owner account. Configure your own Meta app and authorized Page connections to enable real Facebook operations.

For cost-free local caption testing, set `AI_PROVIDER=fake`. For real Grok generation, set `AI_PROVIDER=grok` and supply your own `XAI_API_KEY` in the server environment. With a key and no explicit provider, Grok is selected automatically and requests may incur charges. Use `AI_PROVIDER=off` to disable generation. Never commit secrets.

## Development

```bash
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm test:integration
pnpm build
pnpm --filter @phobo/web-e2e exec playwright install chromium
pnpm e2e
```

See [developer documentation](docs/README.md) and [deployment guide](docs/DEPLOY.md) for more details.
