export { PrismaClient, Prisma } from './generated/prisma/client.js';
export type {
  Organization,
  User,
  Membership,
  Session,
  Invitation,
  AuditLog,
  JobOutbox,
  DomainEvent,
  DomainEventDelivery,
  FeatureFlag,
  MembershipRole,
  OutboxKind,
  EventConsumer,
  DeliveryStatus,
  ActorType,
  MetaConnection,
  MetaConnectionStatus,
  FacebookPage,
  FacebookPageStatus,
  PageGrant,
  PageGrantPermission,
  MediaAsset,
  MediaKind,
  MediaStatus,
  NotificationChannel,
  NotificationLog,
  NotificationKind,
  ContentItem,
  ContentVersion,
  ContentVariant,
  Approval,
  ContentType,
  ContentStatus,
  MediaMode,
  ApprovalDecision,
  Publication,
  PublicationStatus,
  PublicationAttempt,
  PublicationAttemptOutcome,
  SeedComment,
  SeedCommentStatus,
  IdempotencyKey,
  Campaign,
  CampaignKind,
  CampaignStatus,
} from './generated/prisma/client.js';
export { getBasePrisma, disconnectPrisma } from './client.js';
export {
  createTenantClient,
  createSystemClient,
  TENANT_SCOPED_MODELS,
  RELATION_FIELDS,
  TenantViolationError,
} from './tenant-client.js';
export type { TenantClient, SystemClient } from './tenant-client.js';
export { pingDatabase } from './tooling/ping.js';
export { asSystemTx } from './tooling/as-system-tx.js';
// withAppendOnlyBypass KHÔNG export từ root (DB-01-REVIEW SHOULD-1): chỉ testing/ và tooling ops import trực tiếp.
export * from './repositories/index.js';
export type { TenantContext, SystemContext, DbContext } from '@phobo/shared';
