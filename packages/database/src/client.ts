import { PrismaClient } from './generated/prisma/client.js';
import { PrismaPg } from '@prisma/adapter-pg';

let base: PrismaClient | undefined;

/** Client gốc không scope tenant. KHÔNG export ra ngoài package cho product code; dùng createTenantClient/createSystemClient. */
export function getBasePrisma(): PrismaClient {
  if (!base) {
    base = new PrismaClient({
      adapter: new PrismaPg({
        connectionString: process.env.DATABASE_URL,
        connectionTimeoutMillis: 5_000,
      }),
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
