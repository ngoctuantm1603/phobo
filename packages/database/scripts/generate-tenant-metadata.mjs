import { readFileSync, writeFileSync } from 'node:fs';

// Prisma 7 no longer exports Prisma.dmmf. Produce security-critical tenant metadata
// directly from the validated schema during every `pnpm db:generate`.
const schema = readFileSync(new URL('../prisma/schema.prisma', import.meta.url), 'utf8');
const models = new Map();
const tableNames = {};
let active;
for (const line of schema.split(/\r?\n/)) {
  const start = /^model\s+(\w+)\s*\{/.exec(line);
  if (start) {
    active = start[1];
    models.set(active, []);
    continue;
  }
  if (active && /^\}/.test(line)) {
    active = undefined;
    continue;
  }
  if (!active) continue;
  const mappedTable = /^\s*@@map\("([^"]+)"\)/.exec(line);
  if (mappedTable) tableNames[active] = mappedTable[1];
  const field = /^\s+(\w+)\s+([A-Za-z]\w*(?:\[\]|\?)?)(?:\s|$)/.exec(line);
  if (field) models.get(active).push({ name: field[1], type: field[2].replace(/\[|\]|\?/g, '') });
}
if (models.size === 0) throw new Error('Cannot find Prisma models for tenant metadata');
const scoped = [];
const relations = {};
for (const [model, fields] of models) {
  if (fields.some((field) => field.name === 'organizationId' && !models.has(field.type))) {
    scoped.push(model);
  }
  relations[model] = fields.filter((field) => models.has(field.type)).map((field) => field.name);
  tableNames[model] ??= model;
}
const destination = new URL('../src/generated/prisma/tenant-metadata.ts', import.meta.url);
writeFileSync(
  destination,
  `// Auto-generated from the Prisma schema. Do not edit.\n` +
    `export const TENANT_SCOPED_MODEL_NAMES: readonly string[] = ${JSON.stringify(scoped)};\n` +
    `export const MODEL_TABLE_NAMES: Readonly<Record<string, string>> = ${JSON.stringify(tableNames)};\n` +
    `export const MODEL_RELATION_FIELDS: Readonly<Record<string, readonly string[]>> = ${JSON.stringify(relations)};\n`,
);
