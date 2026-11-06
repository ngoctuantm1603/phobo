import { defineConfig } from 'vitest/config';

// Legacy AUTH-01/ORG-01 fixtures intentionally exercise non-MFA contracts.
// AUTH-02's dedicated MFA e2e file opts back into enforcement explicitly.
process.env.NODE_ENV = 'test';
process.env.MFA_ENFORCE = 'false';

export default defineConfig({
  test: {
    include: ['src/__integration__/**/*.test.ts'],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
