import { defineConfig, type Plugin } from 'vitest/config';

/**
 * Content Security Policy for the production build. The dev server needs
 * inline scripts and a WebSocket for hot reload, so it runs without one.
 * - connect-src: the 3DEP bucket, place search, and the basemap (style, tiles, glyphs, sprites)
 * - script-src 'wasm-unsafe-eval': the laz-perf WebAssembly decoder
 * - style-src 'unsafe-inline': the page style block; scripts set no HTML
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self'",
  "connect-src 'self' https://s3-us-west-2.amazonaws.com https://nominatim.openstreetmap.org https://*.cartocdn.com",
  "img-src 'self' data: blob: https://*.cartocdn.com",
  "style-src 'self' 'unsafe-inline'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
].join('; ');

function contentSecurityPolicy(): Plugin {
  return {
    name: 'content-security-policy',
    apply: 'build',
    transformIndexHtml: () => [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: CSP }, injectTo: 'head-prepend' }],
  };
}

export default defineConfig({
  plugins: [contentSecurityPolicy()],
  server: { port: 5173, strictPort: true, host: '127.0.0.1' },
  worker: { format: 'es' },
  optimizeDeps: { include: ['laz-perf/lib/worker/laz-perf.js'] },
  build: {
    // maplibre-gl ships as one pre-built module (dist/maplibre-gl.mjs, 1.03 MB minified),
    // so its chunk cannot be split. All other chunks stay below the default 500 kB.
    chunkSizeWarningLimit: 1100,
    rolldownOptions: {
      output: {
        // Vendor chunks: the app chunk stays small, and a new app version does not
        // invalidate the cached libraries. luma.gl has its own chunk so that deck.gl
        // and luma.gl each stay below 500 kB.
        codeSplitting: {
          groups: [
            { name: 'maplibre', test: /node_modules[\\/](maplibre-gl|@maplibre)[\\/]/ },
            { name: 'deck', test: /node_modules[\\/](@deck\.gl|@loaders\.gl|@math\.gl|@probe\.gl)[\\/]/, priority: 1 },
            { name: 'luma', test: /node_modules[\\/]@luma\.gl[\\/]/, priority: 2 },
          ],
        },
      },
    },
  },
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
  },
});
