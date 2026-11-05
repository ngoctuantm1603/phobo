import type { Brand } from '@prisma/client';
import { TenantRepository, assertTenantRow, assertTenantRows } from './base.js';

export interface CreateBrandInput {
  name: string;
  slug: string;
  color?: string | null;
}

export type UpdateBrandInput = Partial<CreateBrandInput>;

export class BrandRepository extends TenantRepository {
  list(): Promise<Brand[]> {
    return this.db.brand
      .findMany({ orderBy: [{ name: 'asc' }, { id: 'asc' }] })
      .then((rows) => assertTenantRows(rows, this.ctx, 'Brand'));
  }

  async findById(id: string): Promise<Brand | null> {
    const row = await this.db.brand.findFirst({ where: { id } });
    return row ? assertTenantRow(row, this.ctx, 'Brand') : null;
  }

  create(input: CreateBrandInput): Promise<Brand> {
    return this.db.brand.create({
      data: {
        organizationId: this.organizationId,
        name: input.name,
        slug: input.slug,
        color: input.color ?? null,
      },
    });
  }

  async update(id: string, patch: UpdateBrandInput): Promise<Brand | null> {
    const row = await this.db.brand.updateMany({ where: { id }, data: patch });
    if (row.count !== 1) return null;
    return this.findById(id);
  }

  delete(id: string): Promise<number> {
    return this.db.brand.deleteMany({ where: { id } }).then((r) => r.count);
  }
}
