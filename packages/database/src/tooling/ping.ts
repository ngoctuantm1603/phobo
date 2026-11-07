import type { PrismaClient } from '../generated/prisma/client.js';
import { getBasePrisma } from '../client.js';

// Nơi duy nhất được dùng raw query (lint boundary). Chỉ ping, không nhận input người dùng.
export async function pingDatabase(
  prisma: PrismaClient = getBasePrisma(),
  timeoutMs = 2000,
): Promise<boolean> {
  const ping = prisma.$queryRaw`SELECT 1`;
  const timeout = new Promise<never>((_, reject) =>
    setTimeout(() => reject(new Error('db ping timeout')), timeoutMs),
  );
  try {
    await Promise.race([ping, timeout]);
    return true;
  } catch {
    return false;
  }
}
