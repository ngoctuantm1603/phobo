import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

function scan(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = join(dir, entry.name);
    if (entry.isDirectory()) return scan(file);
    return /\.tsx?$/.test(entry.name) && readFileSync(file, 'utf8').includes('\uFFFD') ? [file] : [];
  });
}

describe('UTF-8 source files', () => {
  it('không có ký tự thay thế Unicode U+FFFD trong bất kỳ màn hình nào', () => {
    expect(scan(join(process.cwd(), 'src'))).toEqual([]);
  });
});
