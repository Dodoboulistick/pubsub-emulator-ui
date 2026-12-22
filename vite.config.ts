import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const apiPort = process.env.PUBSUB_UI_PORT || '4780';

export default defineConfig({
  root: 'web',
  plugins: [react(), tailwindcss()],
  resolve: { tsconfigPaths: true },
  build: { outDir: '../dist/web', emptyOutDir: true },
  server: {
    proxy: { '/api': `http://127.0.0.1:${apiPort}` },
  },
});
