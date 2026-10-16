# usgs-lidar-stream

This browser viewer streams USGS 3DEP LiDAR from the public AWS bucket as one continuous point cloud. You pan and zoom a map of the U.S. The viewer loads the points for the area on the screen. The detail increases when you zoom in. The viewer selects the collection projects itself, and it crosses project boundaries without a gap.

You can also show your own data on the point cloud:

- GPS trajectories (GeoJSON, KML, GPX). The viewer drapes the lines on the point-cloud ground.
- Costmaps (GeoTIFF). The viewer drapes the raster on the point-cloud ground as a semi-transparent layer.

All work occurs in the browser. The viewer uses no server component, and it keeps no copy of the data.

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
| `npm test` | Runs the unit tests (Vitest). |
| `npm run test:e2e` | Runs the headless browser tests (Playwright). The tests start the dev server. |
| `node scripts/perf.mjs <url> gpu` | Measures time to first points, FPS, and peak JS heap. Use the Playwright image with `--gpus all`. |
| `node scripts/make-samples.mjs` | Writes the sample overlays to `public/samples/`. |

## Use

- Drag to pan. Right-drag or Ctrl-drag to rotate and tilt. Scroll to zoom.
- Type a town, a state, or a ZIP code in the search box and press Enter. The view moves to the first match. The list below the box shows the other matches. Click a match to go there.
- Points stream from map zoom 9 and higher. At lower zoom levels, the map shows the project footprints and the acquisition years.
- The URL hash holds the view: `#lng,lat,zoom,pitch,bearing`. Copy the URL to share a view.
- The query parameter `?budget=2` sets the point budget to 2 million points. The default is 5 million.

### Controls

| Control | Function |
|---|---|
| Colour | Elevation (viridis), classification (ASPRS codes), intensity, RGB (where the project has it), or project. The project mode shows the seams between projects. |
| Ground only | Shows only class 2 points. |
| Point size, Adaptive point size | Sets the base point size. With the adaptive option, the points grow where the data has less detail than the screen (zoom past the deepest level, or a full budget). |
| Detail (px error) | Sets the screen-space error target. A lower value gives more detail and more points. |
| Point budget | Sets the maximum number of points in memory and on the screen. |
| Project footprints | Shows the project outlines, coloured by acquisition year. Hover over an outline to see the name, the year, and the point count. |
| Trajectory, Costmap | Loads an overlay file. "Load sample overlays" loads the samples in Pike National Forest, Colorado. |

### Test areas

| Area | URL hash |
|---|---|
| Urban: downtown Denver, four overlapping projects (2008 to 2020) | `#-104.99000,39.74000,13.00,45,0` |
| Forest: Pike National Forest, `USGS_LPC_CO_Central_Western_2016_LAS_2018` | `#-105.23000,39.26000,15.50,55,20` |
| Boundary: `CO_DRCOG_2_2020` meets the 2016 project | `#-105.20000,39.38300,14.50,0,0` |

## Data sources

The viewer uses these sources. I checked each source on 2026-10-16.

| Source | Check result |
|---|---|
| `https://s3-us-west-2.amazonaws.com/usgs-lidar-public/<project>/ept.json` | Plain GET requests return `Access-Control-Allow-Origin: *` for `ept.json`, `ept-hierarchy/*.json` and `ept-data/*.laz`. |
| CORS preflight | A request with a `Range` header causes a preflight, and S3 returns HTTP 403. The viewer uses only plain GET requests. |
| EPT SRS | `EPSG:3857` in all projects that I checked. The viewer rejects a project with a different SRS. |
| `https://raw.githubusercontent.com/hobuinc/usgs-lidar/master/boundaries/resources.geojson` | 2,280 projects, 8.7 MB (2.5 MB gzip), with `name`, `id`, `count` and `url`. The file has no year field. |

### Place search

The search uses the OpenStreetMap Nominatim service (`nominatim.openstreetmap.org`), limited to the United States. The browser sends the search text to that service. The viewer obeys the Nominatim usage policy: it sends a request only for Enter or Go (no search while you type), at most one request per second, and it shows the attribution.

- A town or a state: the view fits the bounding box of the place, at zoom 15 or lower. A state view is below zoom 9, so it shows the footprints only.
- A ZIP code (5 digits, or ZIP+4): the view goes to the centre of the postal code at zoom 13. Nominatim gives postal codes a bounding box that is often much too large (about 50 km for 80202).

## Architecture

```
resources.geojson ──> catalog (footprints, years) ──┐
                                                    v
deck.gl camera ──> view (camera, box, zoom) ──> StreamEngine.update()
                                                    │  projectsInView    (pure)
                                                    │  selectNodes       (pure, SSE)
                                                    │  planRequests      (pure)
                                                    │  planEviction      (pure, LRU)
                                                    v
                         DecodePool (Web Workers: fetch, laz-perf, typed arrays)
                                                    │  transferred buffers
                                                    v
                         render: colour, overlap mask, class filter (pure)
                                 -> one PointCloudLayer per node
```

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
3. For a node of an older project, the viewer combines the tiles of the loaded nodes of newer projects at a similar spacing. It grows the result by one cell. The viewer hides the older points in the covered cells.
4. The selection skips an older node when the newer data covers 98% or more of its area.
5. An older project has a lower request priority (factor 0.25) where a newer project overlaps it in the view. Then the newer data loads first.

Where the newer project has no data (for example a gap in its coverage), the older data stays visible.

**Coordinates.** The worker converts EPSG:3857 metres to metres east, north and up from the node centre. It multiplies by cos(latitude), and the layer uses `COORDINATE_SYSTEM.METER_OFFSETS`. Float32 positions then keep a precision of a few millimetres, also in the largest root node.

**Ground reference.** The basemap is flat at z = 0, and the terrain in Colorado is at 1,500 to 3,000 m. Without a correction, the points move away from the basemap in a tilted view. The viewer finds the median ground (class 2) elevation near the view centre and moves the scene down by that value on the GPU (the model matrix of each layer). Thus a change of the reference needs no new buffers.

### Source layout

| Path | Contents |
|---|---|
| `src/catalog/` | Footprint index, acquisition year parse, project order, projects in view. |
| `src/ept/` | `ept.json` and hierarchy parse, node keys and bounds. |
| `src/las/` | LAS header parse and record conversion for point formats 0 to 10. |
| `src/lod/` | SSE node selection, adaptive point size. |
| `src/cache/` | LRU eviction plan and request plan. |
| `src/overlap/` | Occupancy tiles, coverage, overlap masks. |
| `src/color/` | Colour maps, colour modes, class filter, z quantiles, ground elevation. |
| `src/overlays/` | Trajectory parse, height grid and drape, costmap colours and draped cells, file loaders. |
| `src/worker/` | Decode worker, worker pool, message protocol. |
| `src/engine/` | `StreamEngine`: the only stateful part of the streaming. It applies the plans from the pure functions. |
| `src/render/` | deck.gl and MapLibre view, camera conversion, point layers. |
| `src/geocode/` | Place search: Nominatim URL, response parse, zoom choice. |
| `src/ui/` | HUD text. |

The functions in `catalog`, `ept`, `las`, `lod`, `cache`, `overlap`, `color` and `overlays` are pure. They get their state as arguments and return new data. The functions for each point use flat loops over typed arrays.

## Verification

### Unit tests

`npm test` runs 109 tests in 11 files. The tests cover node selection, overlap resolution, LRU eviction, request plans, colour modes, LAS decode (with a real 3DEP node from `CO_Denver_2008`), the camera matrix (compared with the deck.gl projection), and the overlays.

### Headless tests

`npm run test:e2e` runs three Playwright tests:

1. The test opens downtown Denver, waits until the streaming settles, and checks that the point count is more than zero, that more than one project is active, and that the console has no errors.
2. The test loads the sample overlays and checks the overlay information and the console.
3. The test searches the ZIP code 80202 with a mocked Nominatim response and checks the new view.

The tests use a 1 M point budget. Without a GPU, the browser uses software WebGL, which draws 5 M points too slowly for a screenshot.

### Manual test areas

I examined each area with a GPU browser (NVIDIA RTX 5070, Chromium, ANGLE on EGL) at the default budget.

| Area | Observation |
|---|---|
| Urban, Denver | Four projects are active. Only `CO_DRCOG_2_2020` is visible. The viewer hides about 0.8 M older points under it. Buildings and towers in downtown are clear. Lakes show no points, because water gives almost no returns in any project. The project mode shows no visible seam. |
| Forest, Pike National Forest | One project is active. Tree canopies show as class 1 points, because this project classifies ground (class 2) but not vegetation. The ground is visible between the canopies. |
| Boundary, DRCOG 2020 and Central Western 2016 | The two projects meet along the straight edge of the DRCOG data without a gap. The 2016 data fills the area that the DRCOG footprint claims but where DRCOG has no data. The seam is one occupancy cell wide (two point spacings at the current detail), which is 2 to 4 px on the screen. Some areas have no data in any project. Their shape is that of water bodies. |

### Measurements

Production build (`vite preview`), 1600 x 1000 viewport, NVIDIA RTX 5070, default budget (5 M points), `scripts/perf.mjs`:

| Area | First points | Settled | Points at settle | Idle FPS | FPS while the camera moves | Peak JS heap |
|---|---|---|---|---|---|---|
| Urban, Denver | 2.5 s | 6.8 s | 5.00 M | 60 | 54 (p95 frame 33 ms) | 90 MB |
| Forest | 2.8 s | 5.9 s | 5.00 M | 60 | 60 (p95 frame 17 ms) | 66 MB |
| Boundary | 2.5 s | 7.2 s | 5.00 M | 60 | 56 (p95 frame 17 ms) | 76 MB |

The time to first points includes the download and the parse of the 2.5 MB project index. The point buffers use about 90 MB at the full budget. The JS heap does not include these buffers or the GPU memory.

## Known limitations

- **Overlap order is by year only.** The viewer prefers the newest acquisition. It does not compare quality levels (QL0 to QL3) or point density. A newer project with less detail hides an older project with more detail.
- **Seams.** The overlap mask hides older points up to one occupancy cell past the edge of the newer data. At the default detail, this cell is two point spacings, which gives a gap of 2 to 4 px at the seam.
- **Starved older data.** An older project gets a lower priority where a newer project overlaps it. When the budget is full, areas that only the older project covers can show less detail.
- **Footprints for the active set.** The viewer selects active projects with the footprints, at most 24 for each view. A footprint that is too small can exclude a project from a view.
- **No off-screen cache margin.** The budget limits the cache and the view together. The view usually fills the budget, so nodes off the screen leave the cache at once. A pan back loads them again.
- **Elevation reference.** The basemap is flat. The scene moves down to the ground at the view centre. In steep terrain, the points far from the centre are above or below the basemap, and the map labels do not stay on the ground.
- **Globe view.** The viewer uses the Mercator projection only.
- **Overlays on the GPU depth test.** The trajectory and the costmap draw on top of the points (no depth test), so they stay visible under a forest canopy. The costmap uses at most 256 cells on its longer side.
- **Costmap CRS.** The loader reads north-up GeoTIFFs in EPSG:4326, EPSG:4269, EPSG:3857, and the WGS84 and NAD83 UTM zones. It uses band 1 only. The sample costmap values are synthetic.
- **Height for the drape.** The drape uses the loaded points. Before points load, the overlays lie on the reference ground. The height grid uses class 2 points, or the lowest point in a cell where the cell has no class 2 point.
- **Failed nodes.** The viewer does not request a node again after a fetch or decode failure in the same session.
- **Headless GPU tests.** In headless Chromium in Docker, ANGLE on Vulkan stops MapLibre from loading its style. The scripts use ANGLE on EGL.
