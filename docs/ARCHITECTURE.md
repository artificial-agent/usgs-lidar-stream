# Architecture

This document describes the internal design of LiDAR Explorer. For the use of the app, see the [README](../README.md). For the tests and the measurements, see [TESTING.md](TESTING.md).

## Terms

| Term | Definition |
|---|---|
| Project | One LiDAR data collection in the USGS 3DEP archive, for example `CO_DRCOG_2_2020`. The UI calls a project a "survey". The code and this document use "project". |
| EPT | Entwine Point Tiles. The archive keeps each project as an EPT octree of LAZ files. |
| Node | One cell of the octree. Each node is one LAZ file. EPT levels are additive: a child node adds points to the points of its parent. |
| Footprint | The outline of a project in the catalog. The UI calls the footprints "survey outlines". |
| Catalog | The file `public/catalog.json`. It holds the footprint, the name and the point count of each project. The app makes the EPT URL from the name. |
| SSE | Screen-space error: the point spacing of a node, in screen pixels. |
| Trajectory | A line overlay from a GeoJSON, KML or GPX file. The UI calls it a "GPS track". |
| Costmap | A raster overlay from a single-band GeoTIFF file. The UI calls it a "cost map". |

## Data flow

```
catalog.json ─────> catalog (footprints, years, URL check) ──┐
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
                     NodeRenderCache: color, overlap mask, class filter (pure)
                          -> one PointCloudLayer per node
                          -> elevation color on the GPU (ElevationColorExtension)
```

`src/main.ts` is the composition root. It creates the view, the decode pool and the engine, and it connects them to the UI modules. The engine gets its side effects (`fetchJson`, the decoder, the clock) as arguments, so the unit tests can replace them.

## Stack

| Part | Choice | Reason |
|---|---|---|
| Basemap | MapLibre GL JS 6 with the CARTO Dark Matter style | Free vector basemap with no API key. |
| Points and overlays | deck.gl 9.4 (`PointCloudLayer`, `PathLayer`, `SolidPolygonLayer`, `GeoJsonLayer`) | GPU draw calls from typed arrays, with no JavaScript object for each point. |
| LAZ decoder | laz-perf 0.0.7 (WASM) in a pool of Web Workers | The workers write all records into one block of the WASM heap and copy the block one time. They transfer the typed arrays to the main thread without a copy. |
| Overlay files | `@tmcw/togeojson`, `geotiff`, `proj4` | These libraries read KML and GPX files and GeoTIFF rasters, and they convert UTM coordinates to WGS84. |

## Design decisions

**A new repository, not a fork of [`opengeos/maplibre-gl-usgs-lidar`](https://github.com/opengeos/maplibre-gl-usgs-lidar).** That viewer streams one project that you select from search results. It selects one octree depth for the full view from the zoom level. It does not resolve the overlap between projects. These three parts are the core of this viewer, so a fork would replace most of the code.

**deck.gl controls the camera, and MapLibre follows it.** `@deck.gl/mapbox` 9.4 reads private MapLibre fields (`map.transform`, `map.painter`, `map.style._order`). MapLibre 6 does not have these fields. MapLibre 5.x has the critical advisory [GHSA-jrc7-96c5-q579](https://github.com/advisories/GHSA-jrc7-96c5-q579). Thus the viewer uses a deck.gl `Deck` with its own controller. It moves a non-interactive MapLibre map with the public `jumpTo` method. This design uses only public APIs. The points always show on top of the basemap.

**Screen-space error (SSE) selection.** For each candidate node, the viewer calculates the point spacing (cube width / 2^depth / span). It divides the spacing by the distance from the camera to the node box. The result is the spacing in pixels. A max-heap visits the nodes from the largest error to the smallest, across all active projects. The viewer refines a node while its error is larger than the target (default 2 px). The point budget stops the refinement. A node is a candidate only when the selection contains its parent, because EPT levels are additive.

**Overlap resolution from the data, not from the footprints.** A footprint in the upstream index can claim more area than the data covers. For example, the `CO_DRCOG_2_2020` footprint extends about 1.5 km past its data at its south edge. A mask from the footprints would remove the 2016 data under that footprint, and the result would be a hole. Thus the viewer uses these steps:

1. The project order is: the newest acquisition year first, the projects without a year last, then the name.
2. Each worker makes an occupancy tile for its node: the cells (two point spacings wide) that contain points.
3. For a node of an older project, the viewer combines the tiles of the loaded nodes of newer projects at a similar spacing. It closes one-cell gaps in the result (dilate, then erode), and then it shrinks the result by one more cell. The viewer hides the older points in the cells that remain. Thus the older data overlaps the edge of the newer data by about one cell, and the boundary has no gap.
4. The selection skips an older node when the newer data covers 98 % or more of its area.
5. An older project has a lower request priority (factor 0.25) where a newer project overlaps it in the view. Thus the newer data loads first.

Where the newer project has no data (for example, a gap in its coverage), the older data stays visible.

**Recovery from errors.** Each remote resource (project metadata, hierarchy file, node) has a failure record. A transient failure (network error, HTTP 5xx, 408 or 429, decoder timeout, worker crash) blocks the resource for 1, 2, 4 ... 60 s. Then the engine requests the resource again. A permanent failure (other HTTP 4xx, invalid data) stays blocked. The engine forgets a transient record when the view no longer needs the resource. The status line shows the resources that wait for a retry. The catalog uses the same backoff, and the message on the map offers a **Retry** button.

**Recovery of the worker pool.** The pool replaces a worker that fails, and the open jobs of that worker fail as transient. A job without an answer after 30 s fails as transient. Then the pool sends a ping to the worker. When the worker does not answer in 5 s (a blocked decoder), the pool replaces it. After a decoder error, the worker makes a new laz-perf WASM module. When more than 5 consecutive worker starts fail, the jobs fail as permanent.

**Elevation color on the GPU.** A deck.gl layer extension maps the point z through viridis in the vertex shader (a degree-7 polynomial fit, largest error 2.6 of 255). Thus a new color range is one uniform, not a new color buffer for 5 M points. The color attribute holds the hillshade factor. The UI calls this color mode **Height**.

**Hillshade.** The worker puts the points of each node into a grid of the highest z in each cell. It calculates a Lambert factor for each cell from the slope (light from the northwest, 45 degrees above the horizon). Flat ground keeps its full color. The UI control is **3D shading**.

**Noise.** Some older 3DEP projects contain a layer of returns from clouds, about 600 m above the ground. An example is `USGS_LPC_CO_SoPlatteRiver_Lot5_2013_LAS_2015` over Denver. In that project, most of these points have class 11. In the USGS Lidar Base Specification before 2018, class 11 means "withheld". In the ASPRS list of LAS 1.4, class 11 means "road surface". The archive files of the checked projects all use LAS 1.2 with point format 1, so the file format cannot tell the two lists apart. Thus the app selects the class list from the year of the project (`classSchemeOf` in `src/color/modes.ts`):

| Year of the project | Class list | Class 10 | Class 11 | Class 17 |
|---|---|---|---|---|
| 2014 or earlier, or no year | USGS 2012 | Ground near water edges (ignored ground) | Left out (withheld) | Other (set by the survey) |
| 2015 to 2017 | USGS 2014 | Ground near water edges (ignored ground) | Left out (withheld) | Bridge deck |
| 2018 or later | ASPRS | Rail | Road surface | Bridge deck |

**Hide stray points** hides class 11 only with the two USGS lists. It also hides class 7 (low point), class 18 (high noise), and the points with the LAS withheld flag. **Bare ground only** keeps the ignored ground (class 10 with the USGS lists, class 20 with the ASPRS list). Sources: USGS Lidar Base Specification v1.2, table 6, and the [revision history](https://www.usgs.gov/ngp-standards-and-specifications/lidar-base-specification-revision-history) of the specification. The elevation color range uses only the visible points, so hidden noise does not change it.

**Security.** The app writes text into the page only with `textContent`. The catalog parser accepts only bucket URLs and plain project names. The production build has a Content Security Policy (`vite.config.ts`). Scripts come from the app origin only, plus `wasm-unsafe-eval` for laz-perf. Network requests go only to the app origin, the 3DEP bucket, Nominatim and CARTO.

**Coordinates.** The worker converts EPSG:3857 meters to meters east, north and up from the node center. It multiplies by cos(latitude), and the layer uses `COORDINATE_SYSTEM.METER_OFFSETS`. Thus Float32 positions keep a precision of a few millimeters, also in the largest root node.

**Ground reference.** The basemap is flat at z = 0, and the terrain in Colorado is at 1,500 to 3,000 m. Without a correction, the points move away from the basemap in a tilted view. The viewer finds the median ground (class 2) elevation near the view center. It moves the scene down by that value on the GPU (the model matrix of each layer). Thus a change of the reference needs no new buffers.

## Data sources

These results come from a check of each source on 2026-10-16, at commit `90b8618` of this repository.

| Source | Result of the check |
|---|---|
| `https://s3-us-west-2.amazonaws.com/usgs-lidar-public/<project>/ept.json` | Plain GET requests return `Access-Control-Allow-Origin: *` for `ept.json`, `ept-hierarchy/*.json` and `ept-data/*.laz`. |
| CORS preflight | A request with a `Range` header causes a preflight, and S3 returns HTTP 403. Thus the viewer uses only plain GET requests. |
| EPT SRS | `EPSG:3857` in each project of the check. The viewer rejects a project with a different SRS. |
| `hobuinc/usgs-lidar` `boundaries/resources.geojson` | 2,282 projects at commit `89b11ae` (2026-10-16), 8.7 MB, with `name`, `id`, `count` and `url`. The file has no year field. The upstream file changes each day. |

### Catalog

`npm run build:catalog [git-ref]` runs `scripts/build-catalog.mjs`. The script downloads the upstream index at a pinned commit and writes `public/catalog.json`. It keeps a project only when the name starts with a letter or a digit and has only the characters `A-Z a-z 0-9 _ . -`, and when the upstream URL is `<bucket>/<name>/ept.json` directly below `https://s3-us-west-2.amazonaws.com/usgs-lidar-public/`. The app makes the URL from the name, and it does the name check again when it loads the file.

The file is compact JSON. Each project is a row with `id`, `name`, `count` and the footprint. The coordinates are integers at 5 decimals. Each ring stores its first point and then the step to each next point. The file is 1.9 MB (0.58 MB with gzip). The page preloads it from the `<head>`, so the download starts before the app code runs. To get new projects, run the script with a newer commit (or `master`), and commit the result.

The acquisition year comes from the project name, because the upstream index has no year field.

### Place search

The search uses the OpenStreetMap Nominatim service (`nominatim.openstreetmap.org`) and limits the results to the United States. The app sends a request only when the user submits the search. It sends at most one request per second, and it keeps the results for the browser session.

- A town or a state: the view fits the bounding box of the place, at zoom 15 or lower. A state view is below zoom 9, so it shows the footprints only.
- A ZIP code (5 digits, or ZIP+4): the view goes to the center of the postal code at zoom 13. Nominatim gives a postal code a bounding box that is often much too large (about 50 km for 80202).

## Source layout

| Path | Contents |
|---|---|
| `src/main.ts` | Composition root: view, pool, engine, render loop, UI connections. |
| `src/config.ts` | Settings that are not user controls (URLs, default view, timings, limits). |
| `src/catalog/` | Footprint index, URL check, parser for the acquisition year, project order, projects in the view. |
| `src/ept/` | Parsers for `ept.json` and the hierarchy, node keys and bounds. |
| `src/las/` | Parser for the LAS header, and record conversion for point formats 0 to 10 (with the withheld flag). |
| `src/lod/` | SSE node selection, adaptive point size. |
| `src/cache/` | LRU eviction plan and request plan. |
| `src/net/` | HTTP errors, classification as transient or permanent, retry backoff. |
| `src/overlap/` | Occupancy tiles, coverage, hide masks. |
| `src/color/` | Color maps, color modes, class filter, hillshade, z quantiles, ground elevation. |
| `src/overlays/` | Trajectory parser, height grid and drape, costmap cells, file loaders, overlay controller. |
| `src/worker/` | Decoder worker, worker pool with recovery, message protocol. |
| `src/engine/` | `StreamEngine`: the only stateful part of the stream logic. It applies the plans from the pure functions. |
| `src/render/` | deck.gl and MapLibre view, camera conversion, point layers, GPU elevation color, render data for each node, footprint layers, label placement, ground and color references. |
| `src/geocode/` | Place search: Nominatim URL, response parser, zoom choice. |
| `src/ui/` | Panel controls, legend, search, compass and scale bar, map message, point readout, status line, URL state. |

The functions in `catalog`, `ept`, `las`, `lod`, `cache`, `net`, `overlap`, `color` and `overlays` (except `controller.ts` and `loaders.ts`) are pure. They get their state as arguments and return new data. The functions for each point use flat loops over typed arrays.

## Deployment

The workflow `.github/workflows/pages.yml` builds the app and publishes it to GitHub Pages on each push to `master`. It runs `npm run build -- --base=/<repository>/`, because a Pages site is below a subpath. The app has no server part, so the static files in `dist/` are the full site.

To publish a fork, set **Settings → Pages → Source** to **GitHub Actions** in your fork. Any static web server can also serve `dist/`.

## Technical limitations

- **Overlap order is by year only.** The viewer prefers the newest acquisition. It does not compare quality levels (QL0 to QL3) or point density. A newer project with less detail hides an older project with more detail.
- **Seam overlap.** At a project boundary, the older data overlaps the newer data by about one occupancy cell (two point spacings). Where the two projects have different heights (for example, a new building), this band shows points of both years.
- **Class list from the year.** The app selects the class list from the year of the project (see **Noise**). A project that does not follow the list of its year shows wrong class names. For example, a 2016 project that uses class 11 for roads loses its roads while **Hide stray points** is on. Cloud returns with other classes (1, 17) stay visible.
- **Less detail in older data.** An older project gets a lower priority where a newer project overlaps it. When the budget is full, areas that only the older project covers can show less detail.
- **Footprints for the active set.** The viewer selects the active projects with the footprints, at most 24 for each view. A footprint that is too small can exclude a project from a view.
- **No off-screen cache margin.** The budget limits the cache and the view together. The view usually fills the budget, so the nodes off the screen leave the cache immediately. A pan back loads them again.
- **Elevation reference.** The basemap is flat. The scene moves down to the ground at the view center. In steep terrain, the points far from the center are above or below the basemap, and the map labels do not stay on the ground.
- **Map projection.** The viewer uses the Web Mercator projection only. It has no globe view.
- **No depth test for overlays.** The trajectory and the costmap show on top of the points, so they stay visible under a forest canopy. The costmap uses at most 256 cells on its longer side.
- **Costmap CRS.** The loader reads north-up GeoTIFFs in EPSG:4326, EPSG:4269, EPSG:3857, and the WGS84 and NAD83 UTM zones. It uses band 1 only. The values of the example costmap are synthetic.
- **Height for the drape.** The drape uses the loaded points. Before the points load, the overlays lie on the reference ground. The height grid uses class 2 points. Where a cell has no class 2 point, it uses the lowest point in the cell.
- **Catalog updates.** The catalog is a copy at a pinned commit. New 3DEP projects show only after `npm run build:catalog` and a new build.
- **Content Security Policy in a meta tag.** A meta tag cannot set `frame-ancestors`. Set that directive as an HTTP header on the web server.
