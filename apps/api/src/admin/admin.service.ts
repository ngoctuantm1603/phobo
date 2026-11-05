import { Inject, Injectable } from '@nestjs/common';
import { Queue } from 'bullmq';
import {
  FeatureFlagRepository,
  FeatureFlagSystemRepository,
  JobOutboxSystemRepository,
  withSystemTx,
  withTenantTx,
  type Prisma,
} from '@phobo/database';
import {
  AppError,
  ErrorCodes,
  FeatureFlagKeys,
  getFeatureFlagDefault,
  redactString,
  systemContext,
  type FeatureFlagKey,
  type TenantContext,
} from '@phobo/shared';
import type { RequestActor } from '../auth/auth.types.js';
import { AuditService, type AuditRequestMeta } from '../audit/audit.service.js';

export interface FlagUpdateInput {
  key: FeatureFlagKey;
  enabled: boolean;
  payload?: unknown;
  scope: 'organization' | 'global';
}

@Injectable()
export class AdminService {
  constructor(@Inject(AuditService) private readonly audit: AuditService) {}

  async listOutbox(status: 'pending' | 'stale', limit: number) {
    const rows = await new JobOutboxSystemRepository(systemContext('ops-outbox-list')).listForAdmin(
      status,
      limit,
    );
    return {
      data: rows.map((row) => ({
        kind: row.kind,
        aggregateId: row.aggregateId,
        generation: row.generation,
        attempts: row.attempts,
        availableAt: row.availableAt,
        lastError: row.lastError ? redactString(row.lastError).slice(0, 200) : null,
      })),
    };
  }

  async listQueues() {
    const outboxRepo = new JobOutboxSystemRepository(systemContext('ops-queue-counts'));
    const [pending, stale] = await Promise.all([outboxRepo.countPending(), outboxRepo.countClaimedStale()]);
    const redisUrl = process.env.REDIS_URL;
    const names = [
      'publish',
      'reconcile',
      'insights_sync',
      'media_process',
      'notify',
      'maintenance',
    ] as const;
    if (!redisUrl) {
      return {
        data: names.map((name) => ({ name, waiting: null, active: null, failed: null, delayed: null })),
        outbox: { pending, stale },
      };
    }

    const queues = names.map(
      (name) =>
        new Queue(name, {
          connection: { url: redisUrl, maxRetriesPerRequest: 1, enableOfflineQueue: false },
        }),
    );
    try {
      const data = await Promise.all(
        queues.map(async (queue) => {
          try {
            const counts = await queue.getJobCounts('waiting', 'active', 'failed', 'delayed');
            return {
              name: queue.name,
              waiting: counts.waiting ?? 0,
              active: counts.active ?? 0,
              failed: counts.failed ?? 0,
              delayed: counts.delayed ?? 0,
            };
          } catch {
            return { name: queue.name, waiting: null, active: null, failed: null, delayed: null };
          }
        }),
      );
      return { data, outbox: { pending, stale } };
    } finally {
      await Promise.all(queues.map((queue) => queue.close()));
    }
  }

  async listFlags(ctx: TenantContext) {
    const repo = new FeatureFlagRepository(ctx);
    const globalRows = await new FeatureFlagSystemRepository(systemContext('ops-flags-list')).listGlobal();
    const globals = new Map(globalRows.map((row) => [row.key, row]));
    return {
      data: await Promise.all(
        FeatureFlagKeys.map(async (key) => {
          const effective = await repo.get(key);
          const global = globals.get(key);
          return {
            ...effective,
            globalEnabled: global?.enabled ?? getFeatureFlagDefault(key) ?? false,
            globalPayload: global?.payload ?? {},
          };
        }),
      ),
    };
  }

  async updateFlag(ctx: TenantContext, actor: RequestActor, input: FlagUpdateInput, meta: AuditRequestMeta) {
    if (input.scope === 'global' && actor.role !== 'owner') {
      throw new AppError(ErrorCodes.FORBIDDEN, 'Chỉ Owner được cập nhật global flag', 403, {
        action: 'admin.flags',
      });
    }
    // Controller validates this recursively as JSON before it reaches the repository.
    const payload = (input.payload ?? {}) as Prisma.InputJsonValue;
    if (input.scope === 'organization') {
      return withTenantTx(ctx, async (tx) => {
        const repo = new FeatureFlagRepository(ctx, tx);
        const before = await repo.get(input.key);
        const row = await repo.set(input.key, input.enabled, payload);
        await this.audit.record(
          ctx,
          'flag.update',
          {
            targetId: input.key,
            payload: {
              key: input.key,
              scope: input.scope,
              from: { enabled: before.enabled, payload: before.payload },
              to: { enabled: row.enabled, payload: row.payload },
            },
          },
          meta,
          tx,
        );
        return { key: input.key, enabled: row.enabled, payload: row.payload, scope: input.scope };
      });
    }

    const sys = systemContext('ops-global-flag-update', meta.requestId);
    return withSystemTx(sys, async (tx) => {
      const repo = new FeatureFlagSystemRepository(sys, tx);
      const before = await repo.getGlobal(input.key);
      const row = await repo.setGlobal(input.key, input.enabled, payload);
      await this.audit.record(
        sys,
        'flag.update',
        {
          organizationId: ctx.organizationId,
          actorUserId: actor.userId,
          targetId: input.key,
          payload: {
            key: input.key,
            scope: input.scope,
            from: {
              enabled: before?.enabled ?? getFeatureFlagDefault(input.key) ?? false,
              payload: before?.payload ?? {},
            },
            to: { enabled: row.enabled, payload: row.payload },
          },
        },
        meta,
        tx,
      );
      return { key: input.key, enabled: row.enabled, payload: row.payload, scope: input.scope };
    });
  }
}
