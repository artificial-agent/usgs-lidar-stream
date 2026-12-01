# Tests

This document describes the tests, the test areas, and the performance measurements of LiDAR Explorer. For the design of the code, see [ARCHITECTURE.md](ARCHITECTURE.md).

## Checks before a pull request

Run these six checks. The CI workflow (`.github/workflows/ci.yml`) runs the same checks on each pull request and on each push to `master`.

```bash
npm run lint
npm run format:check
npm run typecheck
npm test
npm run build
npm run test:e2e:offline
```

On Linux without Node.js, put `scripts/docker.sh` before each command, for example `scripts/docker.sh npm test`. The script runs the command in the Playwright Docker image.

## Unit tests

`npm test` runs the Vitest unit tests in `tests/unit/`. The tests cover these parts:

- node selection, overlap resolution and hide masks
- LRU eviction, request plans and the retry policy
- the engine: retry after HTTP 503, no retry after HTTP 404, retry of a node or a subtree, cancel, and eviction
- the limits of the engine for projects and coverage
- the worker pool: crash, timeout, blocked worker, and failures at start
- the color modes, the class and noise filters, and the hillshade
- the LAS decoder, with a real 3DEP node from `CO_Denver_2008`
- the camera matrix, compared with the deck.gl projection
- the overlay parsers and the drape
- the UI helpers: URL state, scale bar, messages, readout, and label placement

## Browser tests

`npm run test:e2e` runs the Playwright tests in `tests/e2e/`. Playwright starts a dev server for the tests. Set `E2E_PORT` to use a port other than 5173, for example when two test runs occur at the same time.

The tests use software WebGL (SwiftShader) and a budget of 1 million points (`?budget=1`). Software WebGL draws 5 million points too slowly.

### Offline tests

`npm run test:e2e:offline` runs the tests in `tests/e2e/offline.spec.ts`. These tests need no network. They use a catalog with one project, the real `ept.json` and root node of `CO_Denver_2008`, and an empty basemap style. They examine these items:

- The fixture node streams, and the status line shows that the load is complete. The point readout shows the height above sea level and the readable survey name, and the console has no errors.
- The node request gets HTTP 503 three times. The engine tries again after 1, 2 and 4 s, and then it shows the points.
- The catalog request gets HTTP 503. The message on the map offers **Retry**, and the retry loads the points.
- A view without 3DEP data and a view at an overview zoom show the correct messages and the year legend.
- The legend for **Surface type** lists only the classes in the view.
- On a phone screen (390 x 844 px), the panel starts folded, and the page does not scroll sideways. The open panel leaves most of the map visible.
- On a touch screen, all buttons, including the (i) button of the basemap credits, are at least 44 px. After a search, the panel folds.
- On a phone in landscape (750 x 342 px and 640 x 360 px), the phone layout applies. The open panel leaves most of the map visible, and it does not cover the map buttons.
- An empty search shows a message. After the Back button, the old search result goes away.
- The keyboard focus does not go back to the start of the page when the intro card closes or when **Remove overlays** turns itself off.

### Live tests

The tests in `tests/e2e/live.spec.ts` use the real USGS bucket and the real basemap. They need an internet connection, so the CI workflow does not run them.

- Downtown Denver streams from more than one project without console errors.
- The example overlays load.
- A ZIP code search (with a mocked Nominatim answer) moves the camera.

## Test areas

Add the URL hash to the address of the app, for example `http://127.0.0.1:5173/#-104.99000,39.74000,15.00,45,0`. The hash format is `#longitude,latitude,zoom,pitch,bearing`.

| Area | URL hash | What to examine |
|---|---|---|
| Urban: downtown Denver, projects from 2008 to 2020 that overlap | `#-104.99000,39.74000,15.00,45,0` | Buildings, overlap of many projects, noise from clouds in the 2013 project. |
| Forest: Pike National Forest, `USGS_LPC_CO_Central_Western_2016_LAS_2018` | `#-105.23000,39.26000,15.50,55,20` | Tree canopies, hillshade on ridges. |
| Boundary: `CO_DRCOG_2_2020` meets the 2016 project | `#-105.20000,39.38300,14.50,0,0` | The seam between two projects. Set **Color by** to **Survey**. |
| Overview: Colorado | `#-105.5,39.0,6.5,0,0` | Survey outlines and year labels, the message for the overview zoom. |
| Ocean, west of California | `#-125.0,37.0,9.0,0,0` | The message for a view without 3DEP data. |

## Manual check

A manual check on 2026-10-16 (commit `90b8618`) used Chromium with a desktop GPU (ANGLE on EGL) at the default budget.

| Area | Result |
|---|---|
| Urban, Denver | Three or four projects are active, and the newest data hides about 1.3 M older points. The default view (zoom 15, tilted) shows the downtown towers, colored by height, with hillshade. The noise filter hides the cloud layer of the 2013 project. The elevation range is 1,581 to 1,812 m. Lakes show no points, because water gives almost no returns. |
| Forest, Pike National Forest | One project is active. Tree canopies show as class 1 points, because this project classifies ground (class 2) but not vegetation. The hillshade shows the ridges and the shapes of the canopies. |
| Boundary, DRCOG 2020 and Central Western 2016 | The two projects meet without a gap and without a dark line. The 2016 data fills the area that the DRCOG footprint claims but where DRCOG has no data. A reservoir near the view center has no data in any project. |

## Performance measurements

`scripts/perf.mjs` measures the time to the first points and the time until the view is complete. It also measures the frame rate (idle and while the camera moves) and the peak JS heap. Run the script in the Playwright image while a server serves the app:

```bash
node scripts/perf.mjs '<url>?debug#<hash>' [gpu|swiftshader]
```

The URL needs `?debug`, because a production build has `window.__lidar` only with it. For the `gpu` mode, start the container with `--gpus all -e NVIDIA_DRIVER_CAPABILITIES=all`.

### Results

These results come from a run on 2026-10-16 at commit `90b8618`: production build (`vite preview`), 1600 x 1000 viewport, a desktop GPU, and the default budget (5 M points).

| Area | First points | View complete | Points | Idle FPS | FPS while the camera moves | Peak JS heap |
|---|---|---|---|---|---|---|
| Urban, Denver | 2.3 s | 6.9 s | 5.00 M | 60 | 52 (p95 frame 33 ms) | 82 MB |
| Forest | 2.5 s | 5.6 s | 5.00 M | 60 | 59 (p95 frame 17 ms) | 68 MB |
| Boundary | 2.6 s | 6.7 s | 5.00 M | 60 | 55 (p95 frame 17 ms) | 74 MB |

The time to the first points includes the download and the parse of the catalog. At that commit, the catalog was 4.4 MB, and `vite preview` did not compress it. The point buffers use about 90 MB at the full budget.

**Long session.** A tour of 16 areas (Colorado and large U.S. cities, 3 zoom levels each) kept the JS heap between 189 MB (a view without points) and 328 MB (New York at 5 M points). A forced garbage collection came before each sample. The heap follows the point cache and does not grow from area to area. At the start, the heap at Denver was 257 MB. At the end of the tour, the heap at Denver was 317 MB. This sample came 8 s after the jump, while old nodes can still be in the cache. The engine keeps at most 32 projects in memory.

### GPU in headless Chromium

In headless Chromium in Docker, MapLibre does not load its style when Chromium uses ANGLE on Vulkan. Thus `scripts/perf.mjs` uses ANGLE on EGL (`--use-angle=gl-egl`) in the `gpu` mode. The Playwright tests use SwiftShader (`--use-angle=swiftshader`), which needs no GPU.

## Example overlays

`node scripts/make-samples.mjs` writes the example GPS track and the example cost map to `public/samples/`. The **Load example** button loads these files. The values of the example cost map are synthetic.
