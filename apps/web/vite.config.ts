import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Shared package root also exports server-only crypto helpers. The web app
  // needs only the browser-safe content validator from that same package.
  resolve: {
    alias: [
      {
        find: /^@phobo\/shared$/,
        replacement: fileURLToPath(new URL('../../packages/shared/src/content.ts', import.meta.url)),
      },
    ],
  },
  server: {
    port: 5173,
    proxy: { '/api': { target: 'http://localhost:3000', changeOrigin: true } },
  },
  build: { outDir: 'dist', sourcemap: true },
});
