import { AuditLogSystemRepository, type SystemDb } from '@phobo/database';
import pino from 'pino';
import {
  AUDIT_ACTIONS,
  addAuditRequestId,
  loggerOptions,
  sanitizeAuditPayload,
  systemContext,
  type AuditAction,
} from '@phobo/shared';

export interface WorkerAuditInput {
  targetId?: string | null;
  payload?: Record<string, unknown>;
  requestId?: string;
}

const warnedDroppedKeys = new Set<string>();
const auditLogger = pino(
  loggerOptions({
    service: 'worker',
    version: process.env.PHOBO_VERSION ?? '0.0.1',
    level: process.env.LOG_LEVEL ?? 'info',
  }),
);

export class AuditWriter {
  async record(organizationId: string, action: AuditAction, input: WorkerAuditInput = {}, db?: SystemDb) {
    if (!organizationId) throw new Error('AuditWriter cần organizationId');
    const ctx = systemContext('worker-audit', input.requestId);
    return new AuditLogSystemRepository(ctx, db).append(organizationId, {
      actorType: 'worker',
      action,
      targetType: AUDIT_ACTIONS[action].targetType,
      targetId: input.targetId ?? null,
      payload: addAuditRequestId(
        sanitizeAuditPayload(action, input.payload, (key) => warnDropped(action, key)),
        input.requestId,
      ),
    });
  }
}

function warnDropped(action: AuditAction, key: string): void {
  if (process.env.NODE_ENV === 'production') return;
  const token = `${action}:${key}`;
  if (warnedDroppedKeys.has(token)) return;
  warnedDroppedKeys.add(token);
  auditLogger.warn({ action, key }, 'Audit payload dropped non-whitelisted key');
}
