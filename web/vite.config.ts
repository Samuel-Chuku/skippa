import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const proxy = { '/api': { target: process.env.API_PROXY ?? 'https://api-skippa.hirving.dev', changeOrigin: true, rewrite: (p: string) => p.replace(/^\/api/, '') } };

// A Fiber node in the browser needs shared memory, which browsers allow only on isolated pages. vercel.json does the same for /play.
const headers = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' };

export default defineConfig({
  resolve: { alias: { 'skippa-sdk': fileURLToPath(new URL('../sdk/src/index.ts', import.meta.url)) } },
  server: { proxy, headers },
  preview: { proxy, headers },
  build: { rollupOptions: { input: { home: 'index.html', play: 'play/index.html', try: 'try/index.html', dev: 'dev/index.html', sdk: 'sdk/index.html' } } },
});
