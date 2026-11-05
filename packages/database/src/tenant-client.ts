import { Prisma } from '@prisma/client';
import type { PrismaClient } from '@prisma/client';
import type { SystemContext, TenantContext } from '@phobo/shared';
import { getBasePrisma } from './client.js';

/** Model có cột organization_id — suy từ DMMF để không bỏ sót khi thêm bảng. */
export const TENANT_SCOPED_MODELS: ReadonlySet<string> = new Set(
  Prisma.dmmf.datamodel.models
    .filter((m) => m.fields.some((f) => f.name === 'organizationId' && f.kind === 'scalar'))
    .map((m) => m.name),
);

/** Tên field relation của từng model (DMMF) — dùng để chặn nested relation write (DB-01). */
export const RELATION_FIELDS: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  Prisma.dmmf.datamodel.models.map((m) => [
    m.name,
    new Set(m.fields.filter((f) => f.kind === 'object').map((f) => f.name)),
  ]),
);

export class TenantViolationError extends Error {
  constructor(model: string, operation: string, detail: string) {
    super(`Tenant violation on ${model}.${operation}: ${detail}`);
    this.name = 'TenantViolationError';
  }
}

const READ_OPS = new Set(['findMany', 'findFirst', 'findFirstOrThrow', 'count', 'aggregate', 'groupBy']);
const UNIQUE_OPS = new Set(['findUnique', 'findUniqueOrThrow', 'update', 'delete']);
const MANY_WRITE_OPS = new Set(['updateMany', 'deleteMany']);

type AnyArgs = Record<string, unknown> & {
  where?: Record<string, unknown>;
  data?: unknown;
  create?: unknown;
};

function scopeWhere(
  where: Record<string, unknown> | undefined,
  organizationId: string,
  model: string,
  op: string,
) {
  const w = where ?? {};
  if ('organizationId' in w && w.organizationId !== organizationId) {
    throw new TenantViolationError(model, op, 'where.organizationId khác TenantContext');
  }
  return { ...w, organizationId };
}

/**
 * Chèn organization_id vào data và từ chối mọi nested relation write.
 * Lý do (DB-00-REVIEW SHOULD-1): extension không hiểu nested `connect/create/...` theo model con,
 * nên caller chỉ được truyền scalar FK; repository tự resolve id cùng tenant trước khi ghi.
 */
function scopeData(data: unknown, organizationId: string, model: string, op: string): unknown {
  if (Array.isArray(data)) return data.map((d) => scopeData(d, organizationId, model, op));
  if (data && typeof data === 'object') {
    const d = data as Record<string, unknown>;
    if ('organizationId' in d && d.organizationId !== organizationId) {
      throw new TenantViolationError(model, op, 'data.organizationId khác TenantContext');
    }
    const relations = RELATION_FIELDS.get(model);
    for (const key of Object.keys(d)) {
      if (relations?.has(key)) {
        throw new TenantViolationError(
          model,
          op,
          `nested relation write '${key}' bị cấm — truyền scalar FK và để repository kiểm tra tenant`,
        );
      }
    }
    return { ...d, organizationId };
  }
  return data;
}

/**
 * Prisma client extension tự chèn organization_id vào where/data của mọi model có cột đó.
 * Đây là lớp 1; lớp 2 là composite FK trong DB; lớp 3 là repository + integration test cross-tenant
 * (ARCHITECTURE-v0.2 §1.5, DB-01).
 */
export function createTenantClient(ctx: TenantContext, prisma: PrismaClient = getBasePrisma()) {
  const organizationId = ctx.organizationId;
  return prisma.$extends({
    name: 'tenant-scope',
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          if (!TENANT_SCOPED_MODELS.has(model)) return query(args);
          const a = (args ?? {}) as AnyArgs;
          if (READ_OPS.has(operation) || UNIQUE_OPS.has(operation) || MANY_WRITE_OPS.has(operation)) {
            a.where = scopeWhere(a.where, organizationId, model, operation);
          }
          if (operation === 'create' || operation === 'createMany' || operation === 'createManyAndReturn') {
            a.data = scopeData(a.data, organizationId, model, operation);
          }
          if (operation === 'update' || operation === 'updateMany') {
            a.data = scopeData(a.data, organizationId, model, operation);
          }
          if (operation === 'upsert') {
            a.where = scopeWhere(a.where, organizationId, model, operation);
            a.create = scopeData(a.create, organizationId, model, operation);
            if ('update' in a) a.update = scopeData(a.update, organizationId, model, operation);
          }
          return query(a as never);
        },
      },
    },
  });
}

export type TenantClient = ReturnType<typeof createTenantClient>;

/** Client cho job hệ thống: không scope, nhưng bắt buộc nêu lý do để audit/log. */
export function createSystemClient(ctx: SystemContext, prisma: PrismaClient = getBasePrisma()) {
  if (ctx.kind !== 'system' || !ctx.reason) throw new Error('createSystemClient cần SystemContext có reason');
  return prisma.$extends({ name: `system:${ctx.reason}` });
}

export type SystemClient = ReturnType<typeof createSystemClient>;
