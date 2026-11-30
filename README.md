# usgs-lidar-stream

This browser viewer streams USGS 3DEP LiDAR from the public AWS bucket as one continuous point cloud. You pan and zoom a map of the U.S. The viewer loads the points for the area on the screen. The detail increases when you zoom in. The viewer selects the collection projects itself, and it crosses project boundaries without a visible gap.

**Live demo:** https://artificial-agent.github.io/usgs-lidar-stream/ (a GitHub Pages build of `master`).

You can also show your own data on the point cloud:

- GPS trajectories (GeoJSON, KML, GPX). The viewer drapes the lines on the point-cloud ground.
- Costmaps (GeoTIFF). The viewer drapes the raster on the point-cloud ground as a semi-transparent layer.

All work occurs in the browser. The viewer uses no server component, and it keeps no copy of the point data. It serves only a small project index (`public/catalog.geojson`) with the app.

## Setup

You need Node.js 22 or later.

```bash
npm install && npm run dev
```

Open http://127.0.0.1:5173/ in a browser with WebGL 2.

If your computer has no Node.js, use the Docker wrapper. It runs each command in the Playwright image, which contains Node.js and the browsers:

```bash
scripts/docker.sh npm install
scripts/docker.sh npm run dev
```

### Commands

| Command | Result |
|---|---|
| `npm run dev` | Starts the Vite dev server on port 5173. |
| `npm run build` | Does a type check and writes the production bundle to `dist/`. |
| `npm run preview` | Serves `dist/` on port 4173. |
| `npm run build -- --base=/usgs-lidar-stream/` | Writes a bundle for a site below a subpath, as for GitHub Pages. The workflow `.github/workflows/pages.yml` runs this build and deploys it on each push to `master`. |
| `npm test` | Runs the unit tests (Vitest). |
| `npm run test:e2e` | Runs all headless browser tests (Playwright). The tests start the dev server. |
| `npm run test:e2e:offline` | Runs only the offline browser tests. They use fixtures in place of the external services. |
| `npm run build:catalog [git-ref]` | Builds `public/catalog.geojson` from the upstream project index at a pinned commit. |
| `node scripts/perf.mjs <url>?debug gpu` | Measures time to first points, FPS, and peak JS heap. Use the Playwright image with `--gpus all`. |
| `node scripts/make-samples.mjs` | Writes the sample overlays to `public/samples/`. |

## Use

- Drag to pan. Right-drag or Ctrl-drag to turn and tilt. Scroll to zoom.
- Move the pointer over the points to read a point: latitude, longitude, elevation, class, and project with its year. Below zoom 9, the readout shows the project under the pointer.
- The compass button turns the map to north up. The 2D / 3D button changes between a view straight down and a tilted view. The scale bar shows the ground distance at the view centre.
- The status line at the top left shows the point count, the project count, and the load state. A message at the top shows why a view is empty (zoom too low, no 3DEP data, server errors).
- On a narrow screen (640 px or less), the panel is at the bottom and starts folded. Push **Settings** to open it.
- Type a town, a state, or a ZIP code in the search box and press Enter. The view moves to the first match. The list below the box shows the other matches. Click a match to go there.
- Points stream from map zoom 9 and higher. At lower zoom levels, the map shows the project footprints and the acquisition years.
- The URL hash holds the view: `#lng,lat,zoom,pitch,bearing`. Copy the URL to share a view.
- The query parameter `?budget=2` sets the point limit to 2 million points. The default is 5 million. The viewer limits the value to 0.5 to 50 million.
- The query parameter `?debug` shows the developer HUD and adds `window.__lidar` (statistics and camera control) to a production build.

### Controls

| Control | Function |
|---|---|
| Colour by | Elevation (viridis), class (ASPRS codes), return intensity, true colour (where the project has it), or project. The project mode shows the seams between projects. The elevation range comes from the shown points near the view centre (2 % to 98 % quantiles). |
| Shading | Darkens slopes that face away from a light in the north-west. It applies to all colour modes. |
| Ground only | Shows only class 2 points. |
| Hide noise points | Hides class 7 (low point) and class 18 (high noise), the points with the LAS "withheld" flag, and class 11 in LAS 1.0 to 1.3 data (see "Noise"). On by default. |
| Point size, Fill gaps between points | Sets the base point size. With the fill option, the points grow where the data has less detail than the screen. |
| Detail | Sets the screen-space error target (1 to 8 px). Left gives more detail and more downloads. |
| Point limit (millions) | Sets the maximum number of points in memory and on the screen. |
| Project outlines | Shows the project outlines, coloured by acquisition year, with labels that do not overlap. |
| Trajectory, Costmap | Loads an overlay file. "Load sample overlays" loads the samples in Pike National Forest, Colorado. The costmap uses the magma colour map and shows a legend with its value range. |

### Test areas

| Area | URL hash |
|---|---|
| Urban: downtown Denver, overlapping projects (2008 to 2020) | `#-104.99000,39.74000,13.00,45,0` |
| Forest: Pike National Forest, `USGS_LPC_CO_Central_Western_2016_LAS_2018` | `#-105.23000,39.26000,15.50,55,20` |
| Boundary: `CO_DRCOG_2_2020` meets the 2016 project | `#-105.20000,39.38300,14.50,0,0` |

## Data sources

The viewer uses these sources. I checked each source on 2026-10-16.

| Source | Check result |
|---|---|
| `https://s3-us-west-2.amazonaws.com/usgs-lidar-public/<project>/ept.json` | Plain GET requests return `Access-Control-Allow-Origin: *` for `ept.json`, `ept-hierarchy/*.json` and `ept-data/*.laz`. |
| CORS preflight | A request with a `Range` header causes a preflight, and S3 returns HTTP 403. The viewer uses only plain GET requests. |
| EPT SRS | `EPSG:3857` in all projects that I checked. The viewer rejects a project with a different SRS. |
| `hobuinc/usgs-lidar` `boundaries/resources.geojson` | 2,282 projects at commit `89b11ae` (2026-10-16), 8.7 MB, with `name`, `id`, `count` and `url`. The file has no year field. The upstream file changes each day. |
| `public/catalog.geojson` (built) | The same projects with only `id`, `name`, `url` and `count`, coordinates at 5 decimals: 4.4 MB (1.2 MB gzip). The app loads this file from its own origin. |

### Project index

`npm run build:catalog` downloads the upstream index at a pinned commit and writes `public/catalog.geojson`. The script keeps a feature only when its name is a plain identifier (`A-Z a-z 0-9 _ . -`) and its URL is an `ept.json` directly below `https://s3-us-west-2.amazonaws.com/usgs-lidar-public/`. The app applies the same check again when it loads the file. To get new projects, run the script with a newer commit (or `master`) and commit the result.

### Place search

The search uses the OpenStreetMap Nominatim service (`nominatim.openstreetmap.org`), limited to the United States. The browser sends the search text to that service. The viewer obeys the Nominatim usage policy: it sends a request only for Enter or Go (no search while you type), at most one request per second, and it shows the attribution.

- A town or a state: the view fits the bounding box of the place, at zoom 15 or lower. A state view is below zoom 9, so it shows the footprints only.
- A ZIP code (5 digits, or ZIP+4): the view goes to the centre of the postal code at zoom 13. Nominatim gives postal codes a bounding box that is often much too large (about 50 km for 80202).

## Architecture

```
catalog.geojson ──> catalog (footprints, years, URL check) ──┐
                                                              v
deck.gl camera ──> view (camera, box, zoom) ──> StreamEngine.update()
                                                   │  projectsInView    (pure)
                                                   │  selectNodes       (pure, SSE)
                                                   │  planRequests      (pure)
                                                   │  planEviction      (pure, LRU)
                                                   │  recordFailure     (pure, retry backoff)
                                                   v
                     DecodePool (Web Workers: fetch, laz-perf, hillshade, occupancy)
                                                   │  transferred buffers
                                                   v
                     NodeRenderCache: colour, overlap mask, class filter (pure)
                          -> one PointCloudLayer per node
                          -> elevation colour on the GPU (ElevationColorExtension)
```

`src/main.ts` is the composition root. It creates the view, the decode pool and the engine, and it connects them to the UI modules. The engine gets its side effects (`fetchJson`, the decoder, the clock) as arguments, so the unit tests replace them.

### Stack

| Part | Choice | Reason |
|---|---|---|
| Basemap | MapLibre GL JS 6 | Free vector basemap. |
| Points and overlays | deck.gl 9.4 (`PointCloudLayer`, `PathLayer`, `SolidPolygonLayer`, `GeoJsonLayer`) | GPU rendering from typed arrays, with no object for each point. |
| LAZ decode | laz-perf 0.0.7 (WASM) in a pool of Web Workers | The workers write all records into one WASM heap block and copy the block one time. They transfer the typed arrays to the main thread without a copy. |
| Overlays | `@tmcw/togeojson`, `geotiff`, `proj4` | KML and GPX parse, GeoTIFF read, UTM to WGS84. |

### Design decisions

**A new repository, not a fork of `opengeos/maplibre-gl-usgs-lidar`.** That viewer streams one project that you select from search results. It selects one octree depth for the full view from the zoom level. It has no overlap resolution between projects. These parts are the core of this viewer, so a fork would replace most of its code.

**deck.gl controls the camera, and MapLibre follows it.** `@deck.gl/mapbox` 9.4 reads private MapLibre fields (`map.transform`, `map.painter`, `map.style._order`). MapLibre 6 does not have these fields. MapLibre 5.x has the critical advisory GHSA-jrc7-96c5-q579. Thus the viewer uses a deck.gl `Deck` with its own controller, and it moves a non-interactive MapLibre map with the public `jumpTo` method. This design uses only public APIs. The points always draw on top of the basemap.

**Screen-space error (SSE) selection.** For each candidate node, the viewer calculates the point spacing (cube width / 2^depth / span) and divides it by the distance from the camera to the node box. The result is the spacing in pixels. A max-heap visits nodes from the largest error to the smallest, across all active projects. The viewer refines a node while its error is larger than the target (default 2 px). The point budget stops the refinement. A node is a candidate only when its parent is selected, because EPT levels are additive.

**Overlap resolution from the data, not from the footprints.** The footprints in `resources.geojson` can claim more area than the data covers. For example, the `CO_DRCOG_2_2020` footprint extends about 1.5 km past its data at its south edge. A footprint mask removed the 2016 data under that footprint, and the result was a hole. The viewer now does these steps:

1. The project order is: the newest acquisition year first, projects without a year last, then the name.
2. Each worker makes an occupancy tile for its node: the cells (two point spacings wide) that contain points.
3. For a node of an older project, the viewer combines the tiles of the loaded nodes of newer projects at a similar spacing. It closes one-cell gaps in the result (dilate, then erode) and then shrinks it by one more cell. The viewer hides the older points in the remaining cells. Thus the older data overlaps the edge of the newer data by about one cell, and the boundary has no gap.
4. The selection skips an older node when the newer data covers 98% or more of its area.
5. An older project has a lower request priority (factor 0.25) where a newer project overlaps it in the view. Then the newer data loads first.

Where the newer project has no data (for example a gap in its coverage), the older data stays visible.

**Recovery from errors.** Each remote resource (project metadata, hierarchy file, node) has a failure record. A transient failure (network error, HTTP 5xx, 408 or 429, a decode timeout, a worker crash) blocks the resource for 1, 2, 4 ... 60 s, then the engine requests it again. A permanent failure (other HTTP 4xx, invalid data) stays blocked. The engine forgets a transient record when the view no longer needs the resource. The status line shows the resources that wait for a retry. The project index uses the same backoff, and the message on the map offers a **Retry** button.

**Worker pool recovery.** The pool replaces a worker that fails, and the open jobs of that worker fail as transient. A job without an answer after 30 s fails as transient. Then the pool sends a ping to the worker; when the worker does not answer in 5 s (a blocked decode), the pool replaces it. After a decode error, the worker makes a new laz-perf WASM module. When workers fail again and again at start (more than 5 times in a row), the jobs fail as permanent.

**Elevation colour on the GPU.** A deck.gl layer extension maps the point z through viridis in the vertex shader (a degree-7 polynomial fit, largest error 2.6 of 255). A new colour range is then one uniform, not a new colour buffer for 5 M points. The colour attribute holds the hillshade factor.

**Shading.** The worker puts the points of each node into a grid of the highest z per cell and calculates a Lambert factor for each cell from the slope (light from the north-west, 45 degrees up). Flat ground keeps its full colour.

**Noise.** Some older 3DEP projects contain a layer of returns from clouds, about 600 m above the ground (for example `USGS_LPC_CO_SoPlatteRiver_Lot5_2013_LAS_2015` over Denver). In that project, most of these points have class 11. In LAS 1.0 to 1.3 data that follows the USGS Lidar Base Specification v1.0, class 11 means "withheld"; in LAS 1.4 it means "road surface". The viewer thus hides class 11 as noise only in nodes with point formats 0 to 5. It also hides the points with the LAS withheld flag. The elevation colour range uses only the shown points, so hidden noise does not change it.

**Security.** The app writes text into the page only with `textContent`. The catalog parser accepts only bucket URLs and plain project names. The production build has a Content Security Policy: scripts from the app origin only (plus `wasm-unsafe-eval` for laz-perf), network requests only to the app origin, the 3DEP bucket, Nominatim and CARTO.

**Coordinates.** The worker converts EPSG:3857 metres to metres east, north and up from the node centre. It multiplies by cos(latitude), and the layer uses `COORDINATE_SYSTEM.METER_OFFSETS`. Float32 positions then keep a precision of a few millimetres, also in the largest root node.

**Ground reference.** The basemap is flat at z = 0, and the terrain in Colorado is at 1,500 to 3,000 m. Without a correction, the points move away from the basemap in a tilted view. The viewer finds the median ground (class 2) elevation near the view centre and moves the scene down by that value on the GPU (the model matrix of each layer). Thus a change of the reference needs no new buffers.

### Source layout

| Path | Contents |
|---|---|
| `src/main.ts` | Composition root: view, pool, engine, render loop, UI wiring. |
| `src/config.ts` | Settings that are not user controls (URLs, default view, timings, limits). |
| `src/catalog/` | Footprint index, URL check, acquisition year parse, project order, projects in view. |
| `src/ept/` | `ept.json` and hierarchy parse, node keys and bounds. |
| `src/las/` | LAS header parse and record conversion for point formats 0 to 10 (with the withheld flag). |
| `src/lod/` | SSE node selection, adaptive point size. |
| `src/cache/` | LRU eviction plan and request plan. |
| `src/net/` | HTTP errors, transient or permanent classification, retry backoff. |
| `src/overlap/` | Occupancy tiles, coverage, hide masks. |
| `src/color/` | Colour maps, colour modes, class filter, hillshade, z quantiles, ground elevation. |
| `src/overlays/` | Trajectory parse, height grid and drape, costmap cells, file loaders, overlay controller. |
| `src/worker/` | Decode worker, worker pool with recovery, message protocol. |
| `src/engine/` | `StreamEngine`: the only stateful part of the streaming. It applies the plans from the pure functions. |
| `src/render/` | deck.gl and MapLibre view, camera conversion, point layers, GPU elevation colour, node render data, footprint layers, label placement, ground and colour references. |
| `src/geocode/` | Place search: Nominatim URL, response parse, zoom choice. |
| `src/ui/` | Panel controls, legend, search, compass and scale bar, map message, point readout, status line, URL state. |

The functions in `catalog`, `ept`, `las`, `lod`, `cache`, `net`, `overlap`, `color` and `overlays` (except `controller.ts` and `loaders.ts`) are pure. They get their state as arguments and return new data. The functions for each point use flat loops over typed arrays.

## Verification

### Unit tests

`npm test` runs 154 tests in 16 files. The tests cover node selection, overlap resolution and hide masks, LRU eviction, request plans, the retry policy, the engine (retry after HTTP 503, no retry after HTTP 404, node and subtree retry, cancel, eviction, project and coverage limits), the worker pool (crash, timeout, blocked worker, start failures), colour modes, the class and noise filters, the hillshade, LAS decode (with a real 3DEP node from `CO_Denver_2008`), the camera matrix (compared with the deck.gl projection), the overlays, and the UI helpers (URL state, scale bar, messages, readout, label placement).

### Headless tests

`npm run test:e2e` runs nine Playwright tests. Six tests are offline: they use a one-project index, the real `ept.json` and root node of `CO_Denver_2008`, and an empty basemap style.

1. Offline: the fixture node streams, the status line shows "complete", the point readout shows the elevation and the project, and the console has no errors.
2. Offline: the node request gets HTTP 503 three times; the engine retries after 1, 2 and 4 s and shows the points.
3. Offline: the project index gets HTTP 503; the message offers **Retry**, and the retry loads the points.
4. Offline: a view without 3DEP data and an overview zoom show the correct messages and the year legend.
5. Offline: the class legend lists only the classes in the view.
6. Offline: on a 390 x 844 screen the panel starts folded, the page does not scroll sideways, and the open panel uses at most 53 % of the height.
7. Live: downtown Denver streams from more than one project without console errors.
8. Live: the sample overlays load.
9. Live: a ZIP code search (mocked Nominatim) moves the camera.

The tests use a 1 M point budget. Without a GPU, the browser uses software WebGL, which draws 5 M points too slowly.

### Manual test areas

I examined each area with a GPU browser (NVIDIA RTX 5070, Chromium, ANGLE on EGL) at the default budget.

| Area | Observation |
|---|---|
| Urban, Denver | Three or four projects are active, and the newest data hides about 1.3 M older points. The default view (zoom 15, tilted) shows the downtown towers in colour by height with shading. The cloud layer of the 2013 project is hidden as noise, and the elevation range is 1,581 to 1,812 m (the old full-data range was about 1,715 to 3,027 m). Lakes show no points, because water gives almost no returns. |
| Forest, Pike National Forest | One project is active. Tree canopies show as class 1 points, because this project classifies ground (class 2) but not vegetation. The shading shows the ridges and the canopy shapes. |
| Boundary, DRCOG 2020 and Central Western 2016 | The two projects meet without the dark line that the earlier build showed (the old mask hid the older points one cell past the newer edge). The 2016 data fills the area that the DRCOG footprint claims but where DRCOG has no data. A reservoir near the view centre has no data in any project. |

### Measurements

Production build (`vite preview`), 1600 x 1000 viewport, NVIDIA RTX 5070, default budget (5 M points), `scripts/perf.mjs`:

| Area | First points | Settled | Points at settle | Idle FPS | FPS while the camera moves | Peak JS heap |
|---|---|---|---|---|---|---|
| Urban, Denver | 2.3 s | 6.9 s | 5.00 M | 60 | 52 (p95 frame 33 ms) | 82 MB |
| Forest | 2.5 s | 5.6 s | 5.00 M | 60 | 59 (p95 frame 17 ms) | 68 MB |
| Boundary | 2.6 s | 6.7 s | 5.00 M | 60 | 55 (p95 frame 17 ms) | 74 MB |

The time to first points includes the download and the parse of the 4.4 MB project index (`vite preview` does not compress it). The point buffers use about 90 MB at the full budget.

**Long session.** A tour of 16 areas (Colorado and large U.S. cities, 3 zoom levels each) kept the JS heap between 189 MB (a view without points) and 328 MB (New York at 5 M points), with a forced garbage collection before each sample. The heap follows the point cache and does not grow from area to area. Back at Denver, the heap was 317 MB (257 MB at the start, 8 s after the jump, while old nodes can still be in the cache). The earlier build grew from 221 MB to 296 MB on the same tour. The engine keeps at most 32 projects in memory.

## Known limitations

- **Overlap order is by year only.** The viewer prefers the newest acquisition. It does not compare quality levels (QL0 to QL3) or point density. A newer project with less detail hides an older project with more detail.
- **Seam overlap.** At a project boundary, the older data overlaps the newer data by about one occupancy cell (two point spacings). Where the two projects have different heights (for example a new building), this band shows points of both years.
- **Noise rule for class 11.** The rule "class 11 is withheld in LAS 1.0 to 1.3 data" comes from the USGS Lidar Base Specification v1.0 and from the data. A LAS 1.2 project that uses class 11 for roads loses its roads while **Hide noise points** is on. Cloud returns with other classes (1, 17) stay visible.
- **Starved older data.** An older project gets a lower priority where a newer project overlaps it. When the budget is full, areas that only the older project covers can show less detail.
- **Footprints for the active set.** The viewer selects active projects with the footprints, at most 24 for each view. A footprint that is too small can exclude a project from a view.
- **No off-screen cache margin.** The budget limits the cache and the view together. The view usually fills the budget, so nodes off the screen leave the cache at once. A pan back loads them again.
- **Elevation reference.** The basemap is flat. The scene moves down to the ground at the view centre. In steep terrain, the points far from the centre are above or below the basemap, and the map labels do not stay on the ground.
- **Point readout on touch screens.** The readout follows the mouse pointer. A tap shows it on some browsers only.
- **Globe view.** The viewer uses the Mercator projection only.
- **Overlays on the GPU depth test.** The trajectory and the costmap draw on top of the points (no depth test), so they stay visible under a forest canopy. The costmap uses at most 256 cells on its longer side.
- **Costmap CRS.** The loader reads north-up GeoTIFFs in EPSG:4326, EPSG:4269, EPSG:3857, and the WGS84 and NAD83 UTM zones. It uses band 1 only. The sample costmap values are synthetic.
- **Height for the drape.** The drape uses the loaded points. Before points load, the overlays lie on the reference ground. The height grid uses class 2 points, or the lowest point in a cell where the cell has no class 2 point.
- **Project index updates.** The index is a copy at a pinned commit. New 3DEP projects show only after `npm run build:catalog` and a new build.
- **Content Security Policy in a meta tag.** A meta tag cannot set `frame-ancestors`. Set that directive as an HTTP header on the web server.
- **Headless GPU tests.** In headless Chromium in Docker, ANGLE on Vulkan stops MapLibre from loading its style. The scripts use ANGLE on EGL.

## License

The code is under the MIT License. See [LICENSE](LICENSE).

The point data comes from the USGS 3D Elevation Program (3DEP). It is in the public domain. The project index in `public/catalog.geojson` comes from [`hobuinc/usgs-lidar`](https://github.com/hobuinc/usgs-lidar). The basemap comes from CARTO and OpenStreetMap, and the place search uses OpenStreetMap Nominatim. Each service has its own terms.
