// Ma trận RBAC theo API-BOUNDARIES-v0.2 §2. RBAC-01 sẽ nối vào guard; DB-00 chỉ cung cấp can().
export const Roles = ['owner', 'admin', 'manager', 'editor', 'operator', 'viewer'] as const;
export type Role = (typeof Roles)[number];

export const PageGrantPermissions = ['view', 'publish', 'approve', 'analytics'] as const;
export type PageGrantPermission = (typeof PageGrantPermissions)[number];

export const Actions = [
  'org.manage',
  'brand.view',
  'member.view',
  'member.invite',
  'member.disable',
  'meta.connect',
  'meta.revoke',
  'page.import',
  'page.view',
  'page.group.manage',
  'page.tag.manage',
  'page.grant.manage',
  'media.view',
  'media.upload',
  'content.view',
  'content.create',
  'content.edit',
  'content.approve',
  'campaign.manage',
  'campaign.view',
  'publication.schedule',
  'publication.pause',
  'publication.cancel',
  'publication.reschedule',
  'publication.retry_anyway',
  'publication.view',
  'insights.view',
  'insights.export',
  'notification.manage',
  'audit.view',
  'admin.health',
  'admin.flags',
] as const;
export type Action = (typeof Actions)[number];

type Rule = { roles: readonly Role[]; grant?: PageGrantPermission };

const ALL: readonly Role[] = Roles;
const FULL: readonly Role[] = ['owner', 'admin'];
const MGR: readonly Role[] = ['owner', 'admin', 'manager'];
const EDIT: readonly Role[] = ['owner', 'admin', 'manager', 'editor'];

/** Mỗi action: role nào được mặc định; `grant` = với role ngoài owner/admin còn cần page grant tương ứng. */
export const MATRIX: Record<Action, Rule> = {
  'org.manage': { roles: FULL },
  'brand.view': { roles: ALL },
  'member.view': { roles: EDIT },
  'member.invite': { roles: FULL },
  'member.disable': { roles: FULL },
  'meta.connect': { roles: FULL },
  'meta.revoke': { roles: FULL },
  'page.import': { roles: FULL },
  'page.view': { roles: ALL, grant: 'view' },
  'page.group.manage': { roles: MGR },
  'page.tag.manage': { roles: MGR },
  'page.grant.manage': { roles: MGR, grant: 'approve' },
  'media.view': { roles: ALL },
  'media.upload': { roles: EDIT },
  'content.view': { roles: ALL },
  'content.create': { roles: EDIT },
  'content.edit': { roles: EDIT },
  'content.approve': { roles: MGR, grant: 'approve' },
  'campaign.manage': { roles: MGR },
  'campaign.view': { roles: ALL },
  'publication.schedule': { roles: ['owner', 'admin', 'manager', 'operator'], grant: 'publish' },
  'publication.pause': { roles: ['owner', 'admin', 'manager', 'operator'], grant: 'publish' },
  'publication.cancel': { roles: ['owner', 'admin', 'manager', 'operator'], grant: 'publish' },
  'publication.reschedule': { roles: ['owner', 'admin', 'manager', 'operator'], grant: 'publish' },
  'publication.retry_anyway': { roles: ['owner', 'admin', 'manager', 'operator'], grant: 'publish' },
  'publication.view': { roles: ALL, grant: 'view' },
  'insights.view': { roles: ALL, grant: 'view' },
  'insights.export': { roles: ALL, grant: 'analytics' },
  'notification.manage': { roles: FULL },
  'audit.view': { roles: FULL },
  'admin.health': { roles: FULL },
  'admin.flags': { roles: FULL },
};

/** Manager được insights.export mặc định không cần grant (SHOULD #10). */
const GRANT_EXEMPT: Partial<Record<Action, readonly Role[]>> = { 'insights.export': ['manager'] };

export interface Actor {
  role: Role;
  /** page_id → permissions; chỉ cần cho action có `grant`. */
  pageGrants?: ReadonlyMap<string, ReadonlySet<PageGrantPermission>>;
}

export interface Resource {
  pageId?: string;
}

export function can(actor: Actor, action: Action, resource: Resource = {}): boolean {
  const rule = MATRIX[action];
  if (!rule.roles.includes(actor.role)) return false;
  if (FULL.includes(actor.role)) return true;
  if (!rule.grant) return true;
  if (GRANT_EXEMPT[action]?.includes(actor.role)) return true;
  if (!resource.pageId) return false;
  return actor.pageGrants?.get(resource.pageId)?.has(rule.grant) ?? false;
}
