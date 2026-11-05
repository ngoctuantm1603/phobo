import { defineConfig } from 'vitest/config';

// Cần DATABASE_URL trỏ tới PostgreSQL đã migrate (CI: service postgres; local: docker compose / PG cài sẵn).
export default defineConfig({
  test: {
    include: ['src/__integration__/**/*.test.ts'],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
