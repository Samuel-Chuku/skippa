import { fileURLToPath } from 'node:url';
import { defineConfig, type Connect } from 'vite';

const proxy = { '/api': { target: process.env.API_PROXY ?? 'https://api-skippa.hirving.dev', changeOrigin: true, rewrite: (p: string) => p.replace(/^\/api/, '') } };

// A Fiber node in the browser needs shared memory, which browsers allow only on isolated pages. vercel.json does the same for /play.
// The connect page stays out, because isolation cuts a page off from wallet popups.
const isolate = (server: { middlewares: Connect.Server }) => {
  server.middlewares.use((req, res, next) => {
    if (!req.url?.startsWith('/connect')) res.setHeader('Cross-Origin-Opener-Policy', 'same-origin').setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    next();
  });
};

export default defineConfig({
  plugins: [{ name: 'isolate', configureServer: isolate, configurePreviewServer: isolate }],
  resolve: { alias: { 'skippa-sdk': fileURLToPath(new URL('../sdk/src/index.ts', import.meta.url)) } },
  server: { proxy },
  preview: { proxy },
  build: { rollupOptions: { input: { home: 'index.html', play: 'play/index.html', connect: 'connect/index.html', try: 'try/index.html', dev: 'dev/index.html', sdk: 'sdk/index.html' } } },
});
