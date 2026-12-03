import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath, URL } from 'node:url';

/**
 * Produces ONE self-contained HTML file (CSS and JS inlined) so the theme can be
 * reviewed on a Windows machine that only has the installed service — no Node,
 * no npm, no dev server. Drop the file anywhere and double-click it.
 *
 * The backend refuses cross-origin mutations and the app is served from a
 * different origin (file://), so this demo build loads the clearly labelled
 * demo dataset. Live data review still uses `npm run dev`.
 */
export default defineConfig({
  plugins: [react(), tailwindcss()],
  define: { __THEME_DEMO__: 'true' },
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  build: {
    outDir: 'dist-single',
    emptyOutDir: true,
    assetsInlineLimit: 100_000_000,
    cssCodeSplit: false,
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
});
