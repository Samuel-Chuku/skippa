import { defineConfig } from 'vite';

const proxy = { '/api': { target: process.env.API_PROXY ?? 'https://api-skippa.hirving.dev', changeOrigin: true, rewrite: (p: string) => p.replace(/^\/api/, '') } };

export default defineConfig({
  server: { proxy },
  preview: { proxy },
  build: { rollupOptions: { input: { home: 'index.html', play: 'play/index.html' } } },
});
