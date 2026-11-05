import { hashPassword } from '@phobo/auth';
import { getBasePrisma, disconnectPrisma } from './client.js';

// Seed dev: org TDH + owner. Mật khẩu owner BẮT BUỘC qua env SEED_OWNER_PASSWORD và không bao giờ in ra log.
// AUTH-01: hash owner bằng Argon2id.
async function main() {
  const password = process.env.SEED_OWNER_PASSWORD;
  if (!password || password.length < 10) {
    throw new Error('SEED_OWNER_PASSWORD chưa set (>= 10 ký tự). Không seed owner khi thiếu mật khẩu.');
  }
  const prisma = getBasePrisma();
  const org = await prisma.organization.upsert({
    where: { slug: 'tdh' },
    update: {},
    create: { name: 'TDH Company', slug: 'tdh', timezone: 'Asia/Ho_Chi_Minh' },
  });
  const hash = await hashPassword(password);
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
  const brand = await prisma.brand.upsert({
    where: { organizationId_slug: { organizationId: org.id, slug: 'ribeto' } },
    update: {},
    create: { organizationId: org.id, name: 'Ribeto', slug: 'ribeto' },
  });
  let metaConnection = await prisma.metaConnection.findFirst({
    where: { organizationId: org.id, providerUserId: 'seed-user' },
  });
  metaConnection ??= await prisma.metaConnection.create({
    data: {
      organizationId: org.id,
      connectedByUserId: owner.id,
      providerUserId: 'seed-user',
      providerAppId: 'seed-app',
      userTokenEnc: '',
      grantedScopes: [],
      status: 'active',
    },
  });
  for (const page of [
    { providerPageId: 'seed-page-1', name: 'TDH Seed Page 1' },
    { providerPageId: 'seed-page-2', name: 'TDH Seed Page 2' },
  ]) {
    await prisma.facebookPage.upsert({
      where: {
        organizationId_providerPageId: { organizationId: org.id, providerPageId: page.providerPageId },
      },
      update: {},
      create: {
        organizationId: org.id,
        brandId: brand.id,
        metaConnectionId: metaConnection.id,
        providerPageId: page.providerPageId,
        name: page.name,
        pageTokenEnc: '',
        tasks: [],
        capabilities: {},
        status: 'active',
      },
    });
  }
  console.log(`Seed OK: org=${org.slug} owner=${owner.email}`);
}

main()
  .catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 1;
  })
  .finally(() => disconnectPrisma());
