import { mkdir, readFile, writeFile } from 'node:fs/promises';
import type { Prisma } from '@phobo/database';
import { hashPassword } from '@phobo/auth';
import { systemContext, type SystemContext } from '@phobo/shared';
import {
  DB_STATE_PATH,
  INVITE_EMAIL,
  OWNER_EMAIL,
  OWNER_NAME,
  OWNER_PASSWORD,
  PREFIX,
  SEED_PAGE_IDS,
  STATE_DIR,
  VIEWER_EMAIL,
  VIEWER_NAME,
  VIEWER_PASSWORD,
} from './constants.js';

interface SavedNotification {
  id: string;
  configEnc: string;
  chatIdMasked: string | null;
  dailyReportHour: number | null;
  dailyReportLastSentDate: string | null;
  events: string[];
  enabled: boolean;
}

export interface FixtureState {
  insightSnapshotIds?: string[];
  organizationId: string;
  ownerUserId: string;
  ownerMembershipId: string;
  viewerUserId: string;
  viewerMembershipId: string;
  pageIds: string[];
  pages: Array<{
    id: string;
    providerPageId: string;
    capabilities: Prisma.JsonObject;
    capabilityCheckedAt: string | null;
  }>;
  notification: SavedNotification | null;
}

type AppendOnlyBypass = <T>(
  ctx: SystemContext,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
) => Promise<T>;

async function databaseModule() {
  return import('@phobo/database');
}

async function systemDb(reason: string) {
  const { createSystemClient } = await databaseModule();
  return createSystemClient(systemContext(reason));
}

async function appendOnlyBypass(): Promise<AppendOnlyBypass> {
  // Cleanup needs the repository's explicit append-only test escape hatch because
  // approvals/content versions may exist by the time global teardown runs.
  const toolingPath = '../../../packages/database/src/tooling/append-only-bypass.ts';
  const tooling = (await import(toolingPath)) as { withAppendOnlyBypass: AppendOnlyBypass };
  return tooling.withAppendOnlyBypass;
}

export function assertSafeE2eDatabaseEnvironment(env: NodeJS.ProcessEnv = process.env): void {
  if (env.E2E_ALLOW_REMOTE_DB === '1') return;
  if (env.NODE_ENV === 'production') {
    throw new Error(
      'QA-01 từ chối thao tác fixture DB khi NODE_ENV=production. Chỉ đặt E2E_ALLOW_REMOTE_DB=1 khi đã xác minh DB test cô lập.',
    );
  }
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('QA-01 cần DATABASE_URL và chỉ cho phép DB test cục bộ/mạng CI an toàn.');
  }
  let hostname: string;
  try {
    hostname = new URL(databaseUrl).hostname.toLowerCase().replace(/^\[|\]$/gu, '');
  } catch {
    throw new Error('QA-01 từ chối DATABASE_URL không hợp lệ.');
  }
  if (!new Set(['localhost', '127.0.0.1', '::1', 'postgres']).has(hostname)) {
    throw new Error(
      `QA-01 từ chối fixture DB host "${hostname}". Chỉ cho phép localhost, 127.0.0.1, ::1 hoặc postgres; override có chủ đích bằng E2E_ALLOW_REMOTE_DB=1.`,
    );
  }
}

export async function setupDatabaseFixtures(): Promise<void> {
  assertSafeE2eDatabaseEnvironment();
  await mkdir(STATE_DIR, { recursive: true });
  await cleanupPrefixedData();

  const db = await systemDb('web-e2e-setup');
  const organization = await db.organization.findUniqueOrThrow({ where: { slug: 'tdh' } });
  const pages = await db.facebookPage.findMany({
    where: { organizationId: organization.id, providerPageId: { in: [...SEED_PAGE_IDS] } },
    orderBy: { providerPageId: 'asc' },
    select: { id: true, providerPageId: true, capabilities: true, capabilityCheckedAt: true },
  });
  if (pages.length !== SEED_PAGE_IDS.length) {
    throw new Error(`QA-01 cần ${SEED_PAGE_IDS.length} seed Pages, tìm thấy ${pages.length}.`);
  }

  const notification = await db.notificationChannel.findUnique({
    where: { organizationId_kind: { organizationId: organization.id, kind: 'telegram' } },
    select: {
      id: true,
      configEnc: true,
      chatIdMasked: true,
      dailyReportHour: true,
      dailyReportLastSentDate: true,
      events: true,
      enabled: true,
    },
  });

  const owner = await upsertFixtureUser(db, {
    email: OWNER_EMAIL,
    displayName: OWNER_NAME,
    password: OWNER_PASSWORD,
  });
  const viewer = await upsertFixtureUser(db, {
    email: VIEWER_EMAIL,
    displayName: VIEWER_NAME,
    password: VIEWER_PASSWORD,
  });
  const ownerMembership = await db.membership.upsert({
    where: { organizationId_userId: { organizationId: organization.id, userId: owner.id } },
    update: { role: 'owner', acceptedAt: new Date(), disabledAt: null },
    create: { organizationId: organization.id, userId: owner.id, role: 'owner', acceptedAt: new Date() },
  });
  const viewerMembership = await db.membership.upsert({
    where: { organizationId_userId: { organizationId: organization.id, userId: viewer.id } },
    update: { role: 'viewer', acceptedAt: new Date(), disabledAt: null },
    create: { organizationId: organization.id, userId: viewer.id, role: 'viewer', acceptedAt: new Date() },
  });
  await db.pageGrant.deleteMany({
    where: { organizationId: organization.id, membershipId: viewerMembership.id },
  });

  for (const page of pages) {
    const current = isRecord(page.capabilities) ? page.capabilities : {};
    await db.facebookPage.update({
      where: { id: page.id },
      data: {
        capabilities: { ...current, canPublish: true, canReadInsights: true },
        capabilityCheckedAt: new Date(),
      },
    });
  }

  const state: FixtureState = {
    organizationId: organization.id,
    ownerUserId: owner.id,
    ownerMembershipId: ownerMembership.id,
    viewerUserId: viewer.id,
    viewerMembershipId: viewerMembership.id,
    pageIds: pages.map((page) => page.id),
    pages: pages.map((page) => ({
      id: page.id,
      providerPageId: page.providerPageId,
      capabilities: isRecord(page.capabilities) ? page.capabilities : {},
      capabilityCheckedAt: page.capabilityCheckedAt?.toISOString() ?? null,
    })),
    notification: notification
      ? {
          ...notification,
          dailyReportLastSentDate: notification.dailyReportLastSentDate?.toISOString() ?? null,
        }
      : null,
  };
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const snapshotRows = pages.flatMap((page, pageIndex) => [
    ...Array.from({ length: 28 }, (_, offset) => ({
      organizationId: organization.id,
      facebookPageId: page.id,
      metric: 'post_engagements' as const,
      period: 'day' as const,
      metricDate: new Date(today.getTime() - (27 - offset) * 86_400_000),
      value: BigInt(offset < 14 ? 10 + pageIndex * 5 : 20 + pageIndex * 5),
    })),
    ...Array.from({ length: 28 }, (_, offset) => ({
      organizationId: organization.id,
      facebookPageId: page.id,
      metric: 'followers_count' as const,
      period: 'lifetime' as const,
      metricDate: new Date(today.getTime() - (27 - offset) * 86_400_000),
      value: BigInt(100 + pageIndex * 100 + offset),
    })),
  ]);
  // Confined to two seeded pages and a rolling 28-day window; save row IDs for exact teardown.
  const snapshots = [];
  for (const row of snapshotRows) {
    const existing = await db.pageMetricSnapshot.findUnique({
      where: {
        facebookPageId_metric_period_metricDate: {
          facebookPageId: row.facebookPageId,
          metric: row.metric,
          period: row.period,
          metricDate: row.metricDate,
        },
      },
    });
    if (!existing) {
      const snapshot = await db.pageMetricSnapshot.create({ data: row });
      snapshots.push(snapshot.id);
    }
  }
  state.insightSnapshotIds = snapshots;
  await writeFile(DB_STATE_PATH, JSON.stringify(state, null, 2), 'utf8');
  await disconnectDatabase();
}

/**
 * Auth spec is stateful: it enables owner MFA midway through the scenario.
 * Playwright retries the whole test without rerunning globalSetup, so restore
 * the owner auth baseline at the start of every attempt.
 */
export async function resetOwnerAuthFixture(): Promise<void> {
  assertSafeE2eDatabaseEnvironment();
  const db = await systemDb('web-e2e-auth-attempt-reset');
  try {
    const owner = await db.user.findUniqueOrThrow({
      where: { email: OWNER_EMAIL },
      select: { id: true },
    });
    await db.session.deleteMany({ where: { userId: owner.id } });
    await db.mfaChallenge.deleteMany({ where: { userId: owner.id } });
    await db.user.update({
      where: { id: owner.id },
      data: {
        mfaSecretEnc: null,
        mfaEnabled: false,
        mfaLastUsedStep: null,
      },
    });
  } finally {
    await disconnectDatabase();
  }
}

export async function readFixtureState(): Promise<FixtureState> {
  return JSON.parse(await readFile(DB_STATE_PATH, 'utf8')) as FixtureState;
}

export async function teardownDatabaseFixtures(): Promise<void> {
  assertSafeE2eDatabaseEnvironment();
  let state: FixtureState | null = null;
  try {
    state = await readFixtureState();
  } catch {
    // A failed setup may not have written state; prefix cleanup is still safe to run.
  }

  try {
    await cleanupPrefixedData();
    await assertPrefixedDataClean();
    if (!state) return;

    const db = await systemDb('web-e2e-restore');
    if (state.insightSnapshotIds?.length)
      await db.pageMetricSnapshot.deleteMany({ where: { id: { in: state.insightSnapshotIds } } });
    for (const page of state.pages) {
      await db.facebookPage.update({
        where: { id: page.id },
        data: {
          capabilities: page.capabilities,
          capabilityCheckedAt: page.capabilityCheckedAt ? new Date(page.capabilityCheckedAt) : null,
        },
      });
    }

    const currentNotification = await db.notificationChannel.findUnique({
      where: { organizationId_kind: { organizationId: state.organizationId, kind: 'telegram' } },
    });
    if (state.notification) {
      await db.notificationChannel.upsert({
        where: { organizationId_kind: { organizationId: state.organizationId, kind: 'telegram' } },
        update: {
          configEnc: state.notification.configEnc,
          chatIdMasked: state.notification.chatIdMasked,
          dailyReportHour: state.notification.dailyReportHour,
          dailyReportLastSentDate: state.notification.dailyReportLastSentDate
            ? new Date(state.notification.dailyReportLastSentDate)
            : null,
          events: state.notification.events,
          enabled: state.notification.enabled,
        },
        create: {
          organizationId: state.organizationId,
          kind: 'telegram',
          configEnc: state.notification.configEnc,
          chatIdMasked: state.notification.chatIdMasked,
          dailyReportHour: state.notification.dailyReportHour,
          dailyReportLastSentDate: state.notification.dailyReportLastSentDate
            ? new Date(state.notification.dailyReportLastSentDate)
            : null,
          events: state.notification.events,
          enabled: state.notification.enabled,
        },
      });
    } else if (currentNotification) {
      await db.notificationChannel.delete({ where: { id: currentNotification.id } });
    }
  } finally {
    await disconnectDatabase();
  }
}

async function upsertFixtureUser(
  db: Awaited<ReturnType<typeof systemDb>>,
  input: { email: string; displayName: string; password: string },
) {
  const passwordHash = await hashPassword(input.password);
  const user = await db.user.upsert({
    where: { email: input.email },
    update: {
      passwordHash,
      displayName: input.displayName,
      status: 'active',
      mfaSecretEnc: null,
      mfaEnabled: false,
      mfaLastUsedStep: null,
      lastLoginAt: null,
    },
    create: { email: input.email, passwordHash, displayName: input.displayName, status: 'active' },
  });
  await db.session.deleteMany({ where: { userId: user.id } });
  await db.mfaChallenge.deleteMany({ where: { userId: user.id } });
  return user;
}

async function cleanupPrefixedData(): Promise<void> {
  const db = await systemDb('web-e2e-cleanup-scan');
  const [contents, campaigns, media, users, brands] = await Promise.all([
    db.contentItem.findMany({ where: { title: { startsWith: PREFIX } }, select: { id: true } }),
    db.campaign.findMany({ where: { name: { startsWith: PREFIX } }, select: { id: true } }),
    db.mediaAsset.findMany({ where: { originalName: { startsWith: PREFIX } }, select: { id: true } }),
    db.user.findMany({ where: { email: { in: [OWNER_EMAIL, VIEWER_EMAIL] } }, select: { id: true } }),
    db.brand.findMany({ where: { name: { startsWith: PREFIX } }, select: { id: true } }),
  ]);
  const contentIds = contents.map((row) => row.id);
  const campaignIds = campaigns.map((row) => row.id);
  const mediaIds = media.map((row) => row.id);
  const userIds = users.map((row) => row.id);
  const brandIds = brands.map((row) => row.id);

  const withBypass = await appendOnlyBypass();
  await withBypass(systemContext('web-e2e-cleanup'), async (tx) => {
    const publications = await tx.publication.findMany({
      where: {
        OR: [
          ...(contentIds.length ? [{ contentItemId: { in: contentIds } }] : []),
          ...(campaignIds.length ? [{ campaignId: { in: campaignIds } }] : []),
          ...(userIds.length ? [{ createdBy: { in: userIds } }] : []),
        ],
      },
      select: { id: true },
    });
    const publicationIds = publications.map((row) => row.id);
    const aggregateIds = [...contentIds, ...campaignIds, ...mediaIds, ...publicationIds];
    if (aggregateIds.length) {
      await tx.jobOutbox.deleteMany({ where: { aggregateId: { in: aggregateIds } } });
      const events = await tx.domainEvent.findMany({
        where: { aggregateId: { in: aggregateIds } },
        select: { id: true },
      });
      const eventIds = events.map((event) => event.id);
      if (eventIds.length) await tx.notificationLog.deleteMany({ where: { eventId: { in: eventIds } } });
      await tx.domainEvent.deleteMany({ where: { id: { in: eventIds } } });
    }
    if (publicationIds.length) await tx.publication.deleteMany({ where: { id: { in: publicationIds } } });
    if (campaignIds.length) await tx.campaign.deleteMany({ where: { id: { in: campaignIds } } });
    if (contentIds.length) await tx.contentItem.deleteMany({ where: { id: { in: contentIds } } });
    if (mediaIds.length) await tx.mediaAsset.deleteMany({ where: { id: { in: mediaIds } } });
    await tx.invitation.deleteMany({ where: { email: INVITE_EMAIL } });
    if (brandIds.length) await tx.brand.deleteMany({ where: { id: { in: brandIds } } });
    if (userIds.length) await tx.user.deleteMany({ where: { id: { in: userIds } } });
  });
}

async function assertPrefixedDataClean(): Promise<void> {
  const db = await systemDb('web-e2e-cleanup-verify');
  const [content, campaign, publication, media, user, invitation, brand] = await Promise.all([
    db.contentItem.count({ where: { title: { startsWith: PREFIX } } }),
    db.campaign.count({ where: { name: { startsWith: PREFIX } } }),
    db.publication.count({
      where: {
        OR: [
          { contentItem: { title: { startsWith: PREFIX } } },
          { campaign: { name: { startsWith: PREFIX } } },
        ],
      },
    }),
    db.mediaAsset.count({ where: { originalName: { startsWith: PREFIX } } }),
    db.user.count({ where: { email: { in: [OWNER_EMAIL, VIEWER_EMAIL] } } }),
    db.invitation.count({ where: { email: INVITE_EMAIL } }),
    db.brand.count({ where: { name: { startsWith: PREFIX } } }),
  ]);
  const counts = { content, campaign, publication, media, user, invitation, brand };
  if (Object.values(counts).some((count) => count !== 0)) {
    throw new Error(`QA-01 teardown còn dữ liệu test: ${JSON.stringify(counts)}`);
  }
}

async function disconnectDatabase(): Promise<void> {
  const { disconnectPrisma } = await databaseModule();
  await disconnectPrisma();
}

function isRecord(value: Prisma.JsonValue): value is Prisma.JsonObject {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
