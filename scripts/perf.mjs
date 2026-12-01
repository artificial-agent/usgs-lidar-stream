// Measures time to first points, settle time, FPS while idle and while the camera moves,
// and peak JS heap. Run it inside the Playwright image against a running server:
//   node scripts/perf.mjs <url> [gpu|swiftshader]
// The URL needs `?debug` (a production build exposes window.__lidar only then).
// GPU mode needs `docker run --gpus all -e NVIDIA_DRIVER_CAPABILITIES=all`.
// ANGLE on EGL is used because ANGLE on Vulkan in headless Docker stops MapLibre from loading its style.
import { chromium } from '@playwright/test';

const url = process.argv[2] ?? 'http://127.0.0.1:4173/';
const mode = process.argv[3] ?? 'gpu';
const args = mode === 'gpu' ? ['--ignore-gpu-blocklist', '--use-angle=gl-egl'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
const browser = await chromium.launch({ channel: 'chromium', args });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const cdp = await page.context().newCDPSession(page);
await cdp.send('Performance.enable');
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

let peakHeap = 0;
const sampleHeap = async () => {
  const { metrics } = await cdp.send('Performance.getMetrics');
  peakHeap = Math.max(peakHeap, metrics.find((m) => m.name === 'JSHeapUsedSize')?.value ?? 0);
};
const heapTimer = setInterval(() => void sampleHeap().catch(() => {}), 250);

// Skip the intro card: it covers the center, where the script drags the camera.
await page.addInitScript(() => {
  try {
    localStorage.setItem('lidar-explorer.intro-seen', '1');
  } catch {
    // No storage: the card shows, and the drag can miss.
  }
});
await page.goto(url);
const renderer = await page.evaluate(() => {
  const gl = document.createElement('canvas').getContext('webgl2');
  const ext = gl?.getExtension('WEBGL_debug_renderer_info');
  return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown';
});
await page.waitForFunction(() => window.__lidar?.stats.settled === true, undefined, { timeout: 120_000 });
const settled = await page.evaluate(() => ({ ...window.__lidar.stats }));

/** Frames per second and 95th-percentile frame time over `ms`, counted with requestAnimationFrame. */
const frameStats = (ms) =>
  page.evaluate(
    (dur) =>
      new Promise((resolve) => {
        const times = [];
        const t0 = performance.now();
        let last = t0;
        const f = (t) => {
          times.push(t - last);
          last = t;
          if (t - t0 < dur) requestAnimationFrame(f);
          else
            resolve({
              fps: +((times.length * 1000) / (t - t0)).toFixed(1),
              p95FrameMs: +times.sort((a, b) => a - b)[Math.floor(times.length * 0.95)].toFixed(1),
            });
        };
        requestAnimationFrame(f);
      }),
    ms,
  );

const idle = await frameStats(3000);
// PROFILE=1: CPU profile of the movement phase, top functions by self time.
const profile = process.env.PROFILE === '1';
if (profile) {
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 200 });
  await cdp.send('Profiler.start');
}
// Orbit and pan with the mouse for 6 s while counting frames; streaming continues meanwhile.
const moving = frameStats(6000);
await page.mouse.move(800, 500);
await page.mouse.down();
for (let i = 0; i < 150; i++) {
  await page.mouse.move(800 + 250 * Math.sin(i / 12), 500 + 150 * Math.cos(i / 12));
  await page.waitForTimeout(30);
}
await page.mouse.up();
const move = await moving;
if (profile) {
  const { profile: prof } = await cdp.send('Profiler.stop');
  const dt = prof.timeDeltas;
  const self = new Map();
  const byId = new Map(prof.nodes.map((n) => [n.id, n]));
  prof.samples.forEach((id, i) => {
    const n = byId.get(id);
    const f = n.callFrame;
    const key = `${f.functionName || '(anon)'} ${f.url.split('/').pop()}:${f.lineNumber + 1}`;
    self.set(key, (self.get(key) ?? 0) + (dt[i] ?? 0));
  });
  const total = [...self.values()].reduce((a, b) => a + b, 0);
  console.error(
    [...self.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 25)
      .map(([k, v]) => `${(v / 1000).toFixed(0).padStart(6)} ms ${((100 * v) / total).toFixed(1).padStart(5)} %  ${k}`)
      .join('\n'),
  );
}
await page.waitForFunction(() => window.__lidar.stats.settled === true, undefined, { timeout: 120_000 }).catch(() => {});
await sampleHeap();
clearInterval(heapTimer);
const end = await page.evaluate(() => ({ ...window.__lidar.stats }));

console.log(
  JSON.stringify(
    {
      url,
      mode,
      renderer,
      firstPointsMs: Math.round(settled.firstPointsMs),
      settledMs: Math.round(settled.settledMs),
      pointsAtSettle: settled.pointsLoaded,
      idle,
      moving: move,
      pointsAfterMove: end.pointsLoaded,
      peakJsHeapMB: +(peakHeap / 1e6).toFixed(0),
      errors,
    },
    null,
    1,
  ),
);
await browser.close();
