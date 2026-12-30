import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: { chunkSizeWarningLimit: 900 },
  // `npm run dev:ui` expects the CLI to be running on 26862 beside it.
  // The CLI refuses requests whose Host and Origin differ, so the Host must reach it unchanged.
  server: { proxy: { '/api': { target: 'http://127.0.0.1:26862', changeOrigin: false } } },
});
