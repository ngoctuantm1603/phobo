import { describe, expect, it } from 'vitest';
import { deltaPair } from './campaigns.service.js';

describe('GROWTH-01 growth delta', () => {
  it('tính delta tuyệt đối và phần trăm so với mốc', () => {
    expect(deltaPair(115, 100)).toEqual({ delta: 15, delta_pct: 15 });
    expect(deltaPair(90, 100)).toEqual({ delta: -10, delta_pct: -10 });
  });

  it('trả null khi thiếu snapshot và không chia cho 0', () => {
    expect(deltaPair(null, 100)).toEqual({ delta: null, delta_pct: null });
    expect(deltaPair(5, null)).toEqual({ delta: null, delta_pct: null });
    expect(deltaPair(5, 0)).toEqual({ delta: 5, delta_pct: null });
  });
});
