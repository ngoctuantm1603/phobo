const FORMULA_PREFIX = /^[=+\-@\t\r]/;

export function escapeSpreadsheetFormula(value: unknown): string {
  const text = String(value ?? '');
  return FORMULA_PREFIX.test(text) ? "'" + text : text;
}
