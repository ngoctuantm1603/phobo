import { randomBytes, scryptSync } from 'node:crypto';
import { getBasePrisma, disconnectPrisma } from './client.js';

// Seed dev: org TDH + owner. Mật khẩu dev in ra console một lần; AUTH-01 sẽ thay bằng argon2id.
async function main() {
  const prisma = getBasePrisma();
  const org = await prisma.organization.upsert({
    where: { slug: 'tdh' },
    update: {},
    create: { name: 'TDH Company', slug: 'tdh', timezone: 'Asia/Ho_Chi_Minh' },
  });
  const password = process.env.SEED_OWNER_PASSWORD ?? randomBytes(9).toString('base64url');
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
  console.log(
    `Seed OK: org=${org.slug} owner=${owner.email}` +
      (process.env.SEED_OWNER_PASSWORD ? '' : ` password=${password}`),
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => disconnectPrisma());
