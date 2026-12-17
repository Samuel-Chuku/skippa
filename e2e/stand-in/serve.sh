#!/bin/sh
# Builds the site with the stand-in wallet and serves it on http://127.0.0.1:4173, using the hosted testnet API.
set -e
cd "$(dirname "$0")/../../web"
VITE_API_URL=/api npx vite build -c ../e2e/stand-in/vite.config.ts --outDir ../e2e/stand-in/dist --emptyOutDir
exec npx vite preview -c ../e2e/stand-in/vite.config.ts --outDir ../e2e/stand-in/dist --host 127.0.0.1 --port 4173
