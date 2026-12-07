import { REDACTED, redactString } from './redact.js';

export const AUDIT_ACTIONS = {
  'auth.login': { targetType: 'session', keys: ['userId', 'organizationId', 'mfa'] },
  'auth.login_failed': { targetType: 'user', keys: ['userId', 'email', 'email_masked', 'reason'] },
  'auth.logout': { targetType: 'session', keys: [] },
  'auth.session.revoke': { targetType: 'session', keys: ['self', 'reason'] },
  'auth.sessions_revoked_on_credential_change': { targetType: 'user', keys: ['reason', 'count'] },
  'auth.mfa_setup_started': { targetType: 'user', keys: [] },
  'auth.mfa_enabled': { targetType: 'user', keys: [] },
  'auth.mfa_disabled': { targetType: 'user', keys: [] },
  'auth.mfa_failed': { targetType: 'user', keys: ['reason'] },
  'auth.switch_org': { targetType: 'organization', keys: ['fromOrganizationId', 'toOrganizationId'] },
  'org.update': { targetType: 'organization', keys: ['changedKeys'] },
  'brand.create': { targetType: 'brand', keys: ['slug'] },
  'brand.update': { targetType: 'brand', keys: ['changedKeys'] },
  'brand.delete': { targetType: 'brand', keys: [] },
  'member.role_change': { targetType: 'membership', keys: ['membershipId', 'from', 'to'] },
  'member.disable': { targetType: 'membership', keys: ['membershipId'] },
  'member.enable': { targetType: 'membership', keys: ['membershipId'] },
  'invitation.create': { targetType: 'invitation', keys: ['email', 'email_masked', 'role'] },
  'invitation.revoke': { targetType: 'invitation', keys: [] },
  'invitation.accept': { targetType: 'invitation', keys: ['email', 'email_masked', 'role'] },
  'secret.reveal': { targetType: 'secret', keys: ['capability', 'resource'] },
  'page.grant.update': { targetType: 'facebook_page', keys: ['pageId', 'changes'] },
  'flag.update': { targetType: 'feature_flag', keys: ['key', 'scope', 'from', 'to'] },
  'meta.connect': { targetType: 'meta_connection', keys: ['providerUserId', 'scopes'] },
  'meta.revoke': { targetType: 'meta_connection', keys: ['connectionId'] },
  'page.import': {
    targetType: 'facebook_page',
    keys: ['pageId', 'providerPageId', 'count', 'providerPageIds'],
  },
  'page.update': { targetType: 'facebook_page', keys: ['pageId', 'changedKeys'] },
  'page.group.update': { targetType: 'page_group', keys: ['groupId', 'action', 'count'] },
  'page.tag.update': { targetType: 'page_tag', keys: ['pageId', 'tagId', 'action', 'count'] },
  'page.capability_recheck': {
    targetType: 'facebook_page',
    keys: ['pageId', 'changed', 'before', 'after'],
  },
  'media.upload': { targetType: 'media_asset', keys: ['mediaId', 'kind', 'sizeBytes', 'sha256'] },
  'media.delete': { targetType: 'media_asset', keys: ['mediaId'] },
  'content.create': { targetType: 'content', keys: ['itemId', 'versionId'] },
  'content.version_created': {
    targetType: 'content',
    keys: ['itemId', 'versionId', 'versionNo', 'fromStatus'],
  },
  'content.variant_update': { targetType: 'content', keys: ['itemId', 'pageId', 'fromStatus'] },
  'content.submit': { targetType: 'content', keys: ['itemId', 'versionId', 'contentId', 'pageId'] },
  'content.approve': { targetType: 'content', keys: ['itemId', 'versionId', 'contentId', 'pageId'] },
  'content.reject': { targetType: 'content', keys: ['itemId', 'versionId', 'contentId', 'pageId', 'reason'] },
  'content.archive': { targetType: 'content', keys: ['itemId'] },
  'ai.caption_generated': { targetType: 'brand', keys: ['brandId', 'model', 'count', 'briefLength'] },
  'campaign.create': { targetType: 'campaign', keys: ['campaignId'] },
  'campaign.update': { targetType: 'campaign', keys: ['campaignId', 'changedKeys'] },
  'campaign.targets': { targetType: 'campaign', keys: ['campaignId', 'count'] },
  'campaign.contents': { targetType: 'campaign', keys: ['campaignId', 'count'] },
  'campaign.generate': {
    targetType: 'campaign',
    keys: ['campaignId', 'generationId', 'count', 'planHash'],
  },
  'campaign.pause': { targetType: 'campaign', keys: ['campaignId', 'affected'] },
  'campaign.resume': { targetType: 'campaign', keys: ['campaignId', 'affected'] },
  'campaign.cancel': { targetType: 'campaign', keys: ['campaignId', 'affected'] },
  'publication.schedule': {
    targetType: 'publication',
    keys: ['publicationId', 'pageId', 'scheduledAt'],
  },
  'publication.create': { targetType: 'publication', keys: ['publicationId', 'from', 'to'] },
  'publication.reschedule': { targetType: 'publication', keys: ['publicationId', 'from', 'to'] },
  'publication.pause': { targetType: 'publication', keys: ['publicationId', 'from', 'to'] },
  'publication.resume': { targetType: 'publication', keys: ['publicationId', 'from', 'to'] },
  'publication.cancel': {
    targetType: 'publication',
    keys: ['publicationId', 'pageId', 'reason', 'from', 'to'],
  },
  'publication.retry': { targetType: 'publication', keys: ['publicationId', 'from', 'to'] },
  'publication.retry_anyway': {
    targetType: 'publication',
    keys: ['publicationId', 'pageId', 'reason', 'from', 'to'],
  },
  'notification.channel.update': {
    targetType: 'notification_channel',
    keys: ['channelId', 'enabled', 'changedKeys', 'events', 'dailyReportHour'],
  },
  'notification.test': { targetType: 'notification_channel', keys: ['channelId'] },
  'notification.detect_chat': {
    targetType: 'notification_channel',
    keys: ['channelId', 'chatCount'],
  },
  'notification.retry': { targetType: 'notification_log', keys: ['logId', 'eventId'] },
  'insights.sync_requested': {
    targetType: 'insight_sync',
    keys: ['pageIds', 'since', 'until'],
  },
  'insights.export': {
    targetType: 'insights_export',
    keys: ['pageIds', 'from', 'to', 'rows'],
  },
  'audit.export': { targetType: 'audit_export', keys: ['rows', 'from', 'to'] },
} as const;

export type AuditAction = keyof typeof AUDIT_ACTIONS;
export const AuditActions = Object.keys(AUDIT_ACTIONS) as AuditAction[];

export type AuditJsonPrimitive = string | number | boolean | null;
export type AuditJsonValue = AuditJsonPrimitive | AuditJsonObject | AuditJsonValue[];
export interface AuditJsonObject {
  [key: string]: AuditJsonValue;
}

export function maskAuditEmail(email: string): string {
  const [local = '', domain = ''] = email.trim().toLowerCase().split('@');
  return local && domain ? `${local.slice(0, 1)}***@${domain}` : '***';
}

export function sanitizeAuditPayload(
  action: AuditAction,
  payload: Record<string, unknown> = {},
  onDropped?: (key: string) => void,
): AuditJsonObject {
  const allowed = new Set<string>(AUDIT_ACTIONS[action].keys);
  const out: AuditJsonObject = {};
  for (const [key, value] of Object.entries(payload)) {
    if (!allowed.has(key)) {
      onDropped?.(key);
      continue;
    }
    const sanitized = sanitizeAuditValue(value, key);
    if (sanitized !== undefined) out[key] = sanitized;
  }
  return out;
}

export function addAuditRequestId(payload: AuditJsonObject, requestId?: string): AuditJsonObject {
  return requestId ? { ...payload, _rid: redactString(requestId) } : payload;
}

const SENSITIVE_KEY =
  /(token|cookie|passw|secret|authorization|session|api_?key|license|signature|nonce|otpauth_uri)/i;
const MAX_AUDIT_DEPTH = 10;

function sanitizeAuditValue(value: unknown, key = '', depth = 0): AuditJsonValue | undefined {
  if (SENSITIVE_KEY.test(key)) return REDACTED;
  if (depth >= MAX_AUDIT_DEPTH && value && typeof value === 'object') return REDACTED;
  if (typeof value === 'string') return /email/i.test(key) ? maskAuditEmail(value) : redactString(value);
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean' || value === null) return value;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'undefined' || typeof value === 'symbol' || typeof value === 'function')
    return undefined;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeAuditValue(item, '', depth + 1) ?? null);
  }
  if (value && typeof value === 'object') {
    const out: AuditJsonObject = {};
    for (const [childKey, childValue] of Object.entries(value as Record<string, unknown>)) {
      const sanitized = sanitizeAuditValue(childValue, childKey, depth + 1);
      if (sanitized !== undefined) out[childKey] = sanitized;
    }
    return out;
  }
  return undefined;
}
