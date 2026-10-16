import { defineConfig } from 'vitest/config';

export default defineConfig({
  server: { port: 5173, strictPort: true, host: '127.0.0.1' },
  worker: { format: 'es' },
  optimizeDeps: { include: ['laz-perf/lib/worker/laz-perf.js'] },
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
  },
});
