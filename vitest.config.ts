import { defineConfig } from 'vitest/config';

// Test cấp repo (lint boundaries). Test từng package nằm trong package.
export default defineConfig({ test: { include: ['tests/**/*.test.ts'] } });
