import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath, URL } from 'node:url';

/**
 * Standalone build for the theme preview.
 *
 * Deliberately independent from the root workspace: its own React 19 and
 * Tailwind 4 toolchain, its own tsconfig and its own dev/build scripts. The
 * production app keeps building with the untouched root configuration.
 */
export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: './',
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: {
    host: '0.0.0.0',
    port: 5273,
    allowedHosts: true,
    proxy: {
      // `ws: true` is required for the terminal: the terminal socket shares the
      // /api prefix, and without it the dev server answers the upgrade with a 404
      // while production (same origin, no proxy) would work — a difference that
      // would only show up in development.
      '/api': { target: 'http://127.0.0.1:4317', changeOrigin: false, ws: true },
      '/health': { target: 'http://127.0.0.1:4317', changeOrigin: false },
    },
  },
  build: { outDir: 'dist', emptyOutDir: true },
});
