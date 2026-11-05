import { randomBytes, scryptSync } from 'node:crypto';
import { getBasePrisma, disconnectPrisma } from './client.js';

// Seed dev: org TDH + owner. Mật khẩu owner BẮT BUỘC qua env SEED_OWNER_PASSWORD và không bao giờ in ra log.
// Hash scrypt tạm cho DB-00; AUTH-01 chuyển sang argon2id.
async function main() {
  const password = process.env.SEED_OWNER_PASSWORD;
  if (!password || password.length < 8) {
    throw new Error('SEED_OWNER_PASSWORD chưa set (>= 8 ký tự). Không seed owner khi thiếu mật khẩu.');
  }
  const prisma = getBasePrisma();
  const org = await prisma.organization.upsert({
    where: { slug: 'tdh' },
    update: {},
    create: { name: 'TDH Company', slug: 'tdh', timezone: 'Asia/Ho_Chi_Minh' },
  });
  const salt = randomBytes(16).toString('hex');
  const hash = `scrypt$${salt}$${scryptSync(password, salt, 32).toString('hex')}`;
  const owner = await prisma.user.upsert({
    where: { email: 'owner@tdh.local' },
    update: {},
    create: { email: 'owner@tdh.local', passwordHash: hash, displayName: 'TDH Owner' },
  });
  await prisma.membership.upsert({
    where: { organizationId_userId: { organizationId: org.id, userId: owner.id } },
    update: {},
    create: { organizationId: org.id, userId: owner.id, role: 'owner', acceptedAt: new Date() },
  });
  console.log(`Seed OK: org=${org.slug} owner=${owner.email}`);
}

main()
  .catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 1;
  })
  .finally(() => disconnectPrisma());
