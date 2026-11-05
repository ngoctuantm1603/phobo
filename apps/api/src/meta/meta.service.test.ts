import { describe, expect, it } from 'vitest';
import { mapWithConcurrency } from './meta.service.js';

describe('META-01 polish helpers', () => {
  it('mapWithConcurrency giữ đúng thứ tự và không vượt quá concurrency=5', async () => {
    let active = 0;
    let maxActive = 0;
    const values = Array.from({ length: 20 }, (_, index) => index);
    const result = await mapWithConcurrency(values, 5, async (value) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return value * 2;
    });

    expect(maxActive).toBe(5);
    expect(result).toEqual(values.map((value) => value * 2));
  });
});
