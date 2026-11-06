import type { Prisma } from '@prisma/client';
import type { SystemTx, TenantTx } from '../repositories/base.js';

export function asSystemTx(tx: Prisma.TransactionClient | TenantTx | SystemTx): SystemTx {
  if (!tx || typeof tx !== 'object' || !('user' in tx) || !('$executeRaw' in tx)) {
    throw new Error('asSystemTx cần Prisma transaction client hợp lệ');
  }
  return tx as SystemTx;
}
