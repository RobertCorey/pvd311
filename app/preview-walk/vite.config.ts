import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));
export default defineConfig({
  root: r('..'), base: './', publicDir: false,
  plugins: [react(), { name: 'tabs', enforce: 'pre', resolveId: (id, from) => (id === './TabBar' && from?.endsWith('components/Layout.tsx') ? r('./TabBar.tsx') : null) }],
  resolve: { alias: { '@shared': r('../../shared') } },
  build: { outDir: '/tmp/walkout', emptyOutDir: true, rollupOptions: { input: r('../walk-preview.html'), output: { entryFileNames: 'app/main.js', chunkFileNames: 'app/[name].js', assetFileNames: 'app/[name][extname]' } } },
});
