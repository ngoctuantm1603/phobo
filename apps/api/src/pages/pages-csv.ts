const HEADERS = [
  'id',
  'name',
  'provider_page_id',
  'brand',
  'groups',
  'tags',
  'status',
  'can_publish',
  'can_read_insights',
  'followers',
  'imported_at',
] as const;

type CsvPage = {
  id: string;
  name: string;
  provider_page_id: string;
  brand?: { name: string } | null;
  groups?: Array<{ name: string }>;
  tags?: Array<{ name: string }>;
  status: string;
  capabilities?: unknown;
  imported_at: Date | string;
};

function quote(value: unknown): string {
  const text = escapeSpreadsheetFormula(value);
  return '"' + text.replace(/"/g, '""') + '"';
}

export function buildPagesCsv(pages: CsvPage[]): string {
  const rows = [HEADERS.map(quote).join(',')];
  for (const page of pages) {
    const capabilities = (page.capabilities ?? {}) as {
      canPublish?: boolean;
      canReadInsights?: boolean;
      followers?: number;
    };
    rows.push(
      [
        page.id,
        page.name,
        page.provider_page_id,
        page.brand?.name ?? '',
        (page.groups ?? []).map((group) => group.name).join('; '),
        (page.tags ?? []).map((tag) => tag.name).join('; '),
        page.status,
        capabilities.canPublish === true ? 'true' : 'false',
        capabilities.canReadInsights === true ? 'true' : 'false',
        typeof capabilities.followers === 'number' ? capabilities.followers : '',
        new Date(page.imported_at).toISOString(),
      ]
        .map(quote)
        .join(','),
    );
  }
  return '\uFEFF' + rows.join('\r\n') + '\r\n';
}
import { escapeSpreadsheetFormula } from '@phobo/shared';
