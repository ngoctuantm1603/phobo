import type { Organization, OrganizationStatus, Prisma } from '../generated/prisma/client.js';
import { SystemRepository } from './base.js';

export interface CreateOrganizationInput {
  name: string;
  slug: string;
  timezone?: string;
}

export interface UpdateOrganizationInput {
  name?: string;
  timezone?: string;
  status?: OrganizationStatus;
  settings?: Prisma.InputJsonValue;
}

/** `organizations` là root tenant → chỉ System repository (login, seed, admin). */
export class OrganizationRepository extends SystemRepository {
  listActiveIds(): Promise<Array<{ id: string }>> {
    return this.db.organization.findMany({
      where: { status: 'active' },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
  }

  findBySlug(slug: string): Promise<Organization | null> {
    return this.db.organization.findUnique({ where: { slug } });
  }

  findById(id: string): Promise<Organization | null> {
    return this.db.organization.findUnique({ where: { id } });
  }

  create(input: CreateOrganizationInput): Promise<Organization> {
    return this.db.organization.create({ data: input });
  }

  update(id: string, patch: UpdateOrganizationInput): Promise<Organization> {
    return this.db.organization.update({ where: { id }, data: patch });
  }
}
