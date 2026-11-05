import { PrismaClient } from '@prisma/client';

let base: PrismaClient | undefined;

/** Client gốc không scope tenant. KHÔNG export ra ngoài package cho product code; dùng createTenantClient/createSystemClient. */
export function getBasePrisma(): PrismaClient {
  if (!base) {
    base = new PrismaClient({
      log: process.env.PRISMA_LOG === '1' ? ['query', 'warn', 'error'] : ['warn', 'error'],
    });
  }
  return base;
}

export async function disconnectPrisma(): Promise<void> {
  if (base) {
    await base.$disconnect();
    base = undefined;
  }
}
