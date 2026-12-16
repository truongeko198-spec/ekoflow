import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  publicDir: 'public',
  build: {
    outDir: path.resolve(__dirname, '../ops-dist'),
    emptyOutDir: true,
    rollupOptions: {
      input: path.resolve(__dirname, 'ops.html'),
    },
  },
  server: {
    port: 5174,
    proxy: {
      '/api': 'http://localhost:3841',
      '/ws': {
        target: 'ws://localhost:3841',
        ws: true,
      },
    },
  },
});
