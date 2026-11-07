import { PrismaClient } from './generated/prisma/client.js';
import { PrismaPg } from '@prisma/adapter-pg';

let base: PrismaClient | undefined;

/** Client gốc không scope tenant. KHÔNG export ra ngoài package cho product code; dùng createTenantClient/createSystemClient. */
export function getBasePrisma(): PrismaClient {
  if (!base) {
    const connectionString = process.env.DATABASE_URL ?? '';
    const schema = connectionString ? new URL(connectionString).searchParams.get('schema') : null;
    base = new PrismaClient({
      adapter: new PrismaPg(
        {
          connectionString,
          connectionTimeoutMillis: 5_000,
          max: 10,
          idleTimeoutMillis: 30_000,
          // PrismaPg timestamp handling assumes a UTC server session.
          options: '-c timezone=UTC',
        },
        schema ? { schema } : undefined,
      ),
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
