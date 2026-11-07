import type { Prisma } from '../generated/prisma/client.js';
import type { SystemTx, TenantTx } from '../repositories/base.js';

export function asSystemTx(tx: Prisma.TransactionClient | TenantTx | SystemTx): SystemTx {
  if (!tx || typeof tx !== 'object' || typeof tx.$executeRaw !== 'function') {
    throw new Error('asSystemTx cần Prisma transaction client hợp lệ');
  }
  return tx as SystemTx;
}
