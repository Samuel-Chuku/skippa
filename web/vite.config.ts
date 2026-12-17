import { fileURLToPath } from 'node:url';
import { defineConfig, type Connect } from 'vite';

const proxy = { '/api': { target: process.env.API_PROXY ?? 'https://api-skippa.hirving.dev', changeOrigin: true, rewrite: (p: string) => p.replace(/^\/api/, '') } };

const overlay = fileURLToPath(new URL('../sdk/src/overlay.ts', import.meta.url));
const SDK = `/@fs${overlay}`;

// A Fiber node in the browser needs shared memory, which browsers allow only on isolated pages. vercel.json does the same for /play.
// The connect page stays out, because isolation cuts a page off from wallet popups.
const isolate = (server: { middlewares: Connect.Server }) => {
  server.middlewares.use((req, res, next) => {
    if (req.url === '/sdk/skippa-sdk.js') req.url = SDK; // what the build writes there
    if (/^\/games\/[a-z-]+\/(\?|$)/.test(req.url ?? '')) req.url = req.url!.replace(/\/(\?|$)/, '/index.html$1');
    if (!/^\/(connect|games)/.test(req.url ?? '')) res.setHeader('Cross-Origin-Opener-Policy', 'same-origin').setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    next();
  });
};

export default defineConfig({
  plugins: [{ name: 'isolate', configureServer: isolate, configurePreviewServer: isolate }],
  resolve: { alias: { 'skippa-sdk': fileURLToPath(new URL('../sdk/src/index.ts', import.meta.url)) } },
  server: { proxy },
  preview: { proxy },
  build: { rollupOptions: { input: { home: 'index.html', play: 'play/index.html', connect: 'connect/index.html', try: 'try/index.html', dev: 'dev/index.html', sdk: 'sdk/index.html', receipt: 'receipt/index.html', 'skippa-sdk': overlay },
    // Other games load this file by name, so it keeps its exports and a fixed address.
    preserveEntrySignatures: 'exports-only',
    output: { entryFileNames: (c) => (c.name === 'skippa-sdk' ? 'sdk/skippa-sdk.js' : 'assets/[name]-[hash].js') },
  } },
});
