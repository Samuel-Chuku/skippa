import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const proxy = { '/api': { target: process.env.API_PROXY ?? 'https://api-skippa.hirving.dev', changeOrigin: true, rewrite: (p: string) => p.replace(/^\/api/, '') } };

export default defineConfig({
  resolve: { alias: { 'skippa-sdk': fileURLToPath(new URL('../sdk/src/index.ts', import.meta.url)) } },
  server: { proxy },
  preview: { proxy },
  build: { rollupOptions: { input: { home: 'index.html', play: 'play/index.html', try: 'try/index.html', dev: 'dev/index.html', sdk: 'sdk/index.html' } } },
});
