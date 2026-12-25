import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const apiPort = process.env.PUBSUB_UI_PORT || '4780';

export default defineConfig({
  root: 'web',
  plugins: [react(), tailwindcss()],
  resolve: { tsconfigPaths: true },
  // The page is served from localhost, so its size is no cost; the default 500 kB warning would show
  // on every `npm install` and `npm start`.
  build: { outDir: '../dist/web', emptyOutDir: true, chunkSizeWarningLimit: 1500 },
  server: {
    // Keep the browser's Host: the API refuses a write whose Origin does not match it, and the
    // string form of a proxy entry would rewrite Host to the API's own address.
    proxy: { '/api': { target: `http://127.0.0.1:${apiPort}`, changeOrigin: false } },
  },
});
