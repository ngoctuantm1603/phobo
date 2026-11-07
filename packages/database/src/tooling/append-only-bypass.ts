import { Prisma } from '../generated/prisma/client.js';
import type { SystemContext } from '@phobo/shared';
import { createSystemClient } from '../tenant-client.js';
import type { SystemTx } from '../repositories/base.js';

/**
 * Cửa thoát có kiểm soát cho trigger append-only (audit_logs, domain_events): chỉ dùng trong tooling
 * (test cleanup, compensating migration, xóa tenant theo quy trình). SET LOCAL nên chỉ hiệu lực trong transaction này.
 * Mọi lần gọi phải có SystemContext.reason rõ ràng để truy vết trong log.
 */
export async function withAppendOnlyBypass<T>(
  ctx: SystemContext,
  fn: (tx: SystemTx) => Promise<T>,
): Promise<T> {
  const client = createSystemClient(ctx);
  return client.$transaction(async (tx) => {
    await tx.$executeRaw(Prisma.sql`SET LOCAL phobo.allow_append_only_mutation = 'on'`);
    return fn(tx as unknown as SystemTx);
  });
}
