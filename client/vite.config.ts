import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const DEFAULT_EKOFLOW_SERVER = String(process.env.EKOFLOW_DEFAULT_SERVER || 'https://app.ekotech.io.vn').trim().replace(/\/+$/, '');

export default defineConfig({
  plugins: [react(), tailwindcss()],
  define: {
    __EKOFLOW_DEFAULT_SERVER__: JSON.stringify(DEFAULT_EKOFLOW_SERVER),
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('node_modules/react/') || id.includes('node_modules/react-dom/') || id.includes('node_modules/scheduler/') || id.includes('node_modules\\react\\') || id.includes('node_modules\\react-dom\\') || id.includes('node_modules\\scheduler\\')) {
            return 'vendor-react';
          }
          if (id.includes('motion')) return 'vendor-motion';
          if (id.includes('lucide-react')) return 'vendor-icons';
          if (id.includes('yjs') || id.includes('@tanstack/react-virtual') || id.includes('lib0')) {
            return 'vendor-collab';
          }
          return undefined;
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:3840',
      '/uploads': 'http://localhost:3840',
      '/ws': {
        target: 'ws://localhost:3840',
        ws: true
      }
    }
  }
});
