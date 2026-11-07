import { getBasePrisma } from '../client.js';

/** DB-02 integration guard: compare Prisma generator metadata against actual tenant-scoped tables. */
export async function listOrganizationScopedTables(): Promise<string[]> {
  const columns = await getBasePrisma().$queryRaw<Array<{ table_name: string }>>`
    SELECT DISTINCT table_name
    FROM information_schema.columns
    WHERE table_schema = current_schema() AND column_name = 'organization_id'
  `;
  return columns.map((column) => column.table_name);
}
