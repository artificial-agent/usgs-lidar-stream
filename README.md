# LiDAR Explorer (`usgs-lidar-stream`)

[![CI](https://github.com/artificial-agent/usgs-lidar-stream/actions/workflows/ci.yml/badge.svg)](https://github.com/artificial-agent/usgs-lidar-stream/actions/workflows/ci.yml)
**[Open the live demo](https://artificial-agent.github.io/usgs-lidar-stream/)**

[![LiDAR Explorer: the Grand Canyon as a 3D point cloud, colored by height](docs/images/hero.jpg)](https://artificial-agent.github.io/usgs-lidar-stream/)

LiDAR Explorer shows 3D laser scans of the United States on a map in your web browser.

- **One continuous point cloud.** The public archive of the USGS 3D Elevation Program (3DEP) holds more than 2,000 separate LiDAR surveys. LiDAR Explorer shows them as one point cloud. You move across survey boundaries, and you do not select a survey.
- **The newest survey has priority.** Where two surveys cover the same ground, the app finds the overlap from the points. It shows the newest survey. Where the newer survey has no points, the older points stay visible.
- **No server.** Your browser downloads the points directly from the public USGS archive on AWS. The app is a set of static files.

LiDAR Explorer is an independent project. It is not affiliated with the USGS.

## Try it

Click a link to open the live demo at that place.

| Place | What to look at |
|---|---|
| [Grand Canyon, Arizona](https://artificial-agent.github.io/usgs-lidar-stream/#-112.05000,36.08500,13.20,60,0) | Canyon walls and cliffs in 3D. The color shows the height. |
| [Downtown Denver, Colorado](https://artificial-agent.github.io/usgs-lidar-stream/#-104.99000,39.74000,15.00,45,0) | Tall buildings in 3D. Surveys from 2008 to 2020 cover the city, and the app shows the newest data. |
| [Pike National Forest, Colorado](https://artificial-agent.github.io/usgs-lidar-stream/#-105.23000,39.26000,15.50,55,20) | Trees on mountain ridges. Turn on **Bare ground only** to hide the trees. |
| [A survey boundary south of Denver](https://artificial-agent.github.io/usgs-lidar-stream/#-105.20000,39.38300,14.50,0,0) | A 2020 survey meets a 2016 survey without a gap. Set **Color by** to **Survey** to see the boundary. |

## Quick start

You need [Node.js](https://nodejs.org/) version 22.13 or a later 22.x version, version 24, or version 26 or later. The file `.nvmrc` selects version 24.

```bash
git clone https://github.com/artificial-agent/usgs-lidar-stream.git
cd usgs-lidar-stream
npm ci
npm run dev
```

Open http://127.0.0.1:5173/ in a browser with WebGL 2.

### Docker on Linux

If your Linux computer has no Node.js, use the script `scripts/docker.sh`. It runs each command in the Playwright Docker image, which contains Node.js and the test browsers.

```bash
scripts/docker.sh npm ci
scripts/docker.sh npm run dev
```

The script uses the host network of Docker, so that your browser can open the dev server. Docker Desktop on macOS and Windows does not supply the host network by default. On these systems, install Node.js.

### Commands

| Command | Result |
|---|---|
| `npm run dev` | Starts the dev server on port 5173. |
| `npm run build` | Does a type check and writes the production files to `dist/`. |
| `npm run preview` | Serves `dist/` on port 4173. |
| `npm test` | Runs the unit tests. |
| `npm run test:e2e:offline` | Runs the browser tests that need no network. |
| `npm run test:e2e` | Runs all browser tests. Some tests need an internet connection. |
| `npm run lint` | Examines the code with ESLint. |
| `npm run format` | Formats the code and the config files with Prettier. |
| `npm run format:check` | Shows the files that Prettier would change. It changes no file. |
| `npm run build:catalog` | Makes the survey catalog again from the upstream index. See [ARCHITECTURE.md](docs/ARCHITECTURE.md#catalog). |

## Use

### Move the map

| Action | Mouse | Touch screen |
|---|---|---|
| Move | Drag. | Drag with one finger. |
| Zoom | Scroll. | Pinch. |
| Turn and tilt | Right-drag, or hold Ctrl and drag. | Turn and tilt with two fingers. |
| Read a point | Point at the data. | Tap the data. |

- The buttons at the bottom left of the map zoom in and out, turn the map to north up, and change between a 2D view and a 3D view. On a phone, these buttons are at the top right.
- When you zoom out to a large area, the map shows the survey outlines and their years. Click an outline to fly to that survey, or click **Zoom in to see points**.
- When the view shows no points, a message on the map tells you why. Where no survey covers the area, click **Go to the nearest survey**.
- Type a town, a state, or a ZIP code in the search box, and push the Enter key. The map moves to the first match. A button below the box shows the other matches.
- The address in your browser holds the view, the **Color by** setting, and the switches. Copy the address to share the view. The Back button of your browser returns to the view before a search or a jump.
- The intro card opens on your first visit. The **About** button at the top of the panel opens it again.

### Controls

The panel shows the most important controls at the top. The other controls are in three sections: **Display**, **Quality**, and **Your data**. These sections are closed at the start. Click a section title to open it. On a phone, the panel is at the bottom of the screen and starts closed. After a search, a jump, or **Load example**, the panel on a phone closes, so that you see the map.

| Control | Function |
|---|---|
| **Color by** | Selects what the point color shows. **Height**: height above sea level. **Surface type**: ground, buildings, trees, water and other types, as the survey labels them. **Laser brightness**: how strongly each surface reflected the laser. **Photo color**: colors from aerial photos, where the survey has them. **Survey**: one color for each survey, so you see where surveys meet. |
| **3D shading** | Makes the slopes that face away from the light darker. |
| **Bare ground only** | Hides buildings and trees. |
| **Hide stray points** | Hides laser errors, such as birds and low points. This control is on at the start. |
| **Point size** | Sets the size of the points on the screen. |
| **Fill gaps** | Draws larger points where the data is sparse. |
| **Detail** | Move the slider to the left for less detail, or to the right for more detail. More detail downloads more data. |
| **Max points (millions)** | Sets the maximum number of points in memory, from 0.5 to 50 million. A lower value makes the app faster on a slow computer or a phone. |
| **Survey outlines** | Shows the outline of each survey, colored by the year of the survey. |
| **GPS track** | Loads a line from a GeoJSON, KML, or GPX file, and puts it on the ground. |
| **Cost map** | Loads a single-band GeoTIFF raster, and puts it on the ground as a semi-transparent layer. |
| **Cost map opacity** | Makes the cost map more or less transparent. |
| **Load example** | Loads an example GPS track and an example cost map in Pike National Forest, Colorado. |
| **Remove overlays** | Removes the GPS track and the cost map. |

Your files stay in your browser. The app does not upload them. A cost map must be north-up, in EPSG:4326, EPSG:4269, EPSG:3857, or a WGS84 or NAD83 UTM zone. The app uses band 1 only.

### URL options

- `?budget=2` sets **Max points** to 2 million at the start.
- `?color=` sets **Color by**. The values are `height`, `surface`, `brightness`, `photo`, and `survey`.
- `shading`, `bareground`, `hidestray`, and `outlines` set **3D shading**, **Bare ground only**, **Hide stray points**, and **Survey outlines**. Use `1` for on and `0` for off, for example `?color=surface&bareground=1`.
- `?debug` shows a developer HUD. In a production build, it also adds `window.__lidar` (statistics and camera control).

## Data and credits

The MIT License of this repository covers the code only. It does not cover the data that the app shows.

| Data | Source | Terms |
|---|---|---|
| Point clouds | [USGS 3D Elevation Program (3DEP)](https://www.usgs.gov/3d-elevation-program), from the public bucket `usgs-lidar-public` on AWS ([Registry of Open Data on AWS](https://registry.opendata.aws/usgs-lidar/)) | Public domain. Credit: U.S. Geological Survey, 3D Elevation Program. |
| Survey catalog, `public/catalog.json` | Made from `boundaries/resources.geojson` in [`hobuinc/usgs-lidar`](https://github.com/hobuinc/usgs-lidar) at commit [`89b11ae`](https://github.com/hobuinc/usgs-lidar/tree/89b11aec74a6578ad7ce597b9d4eab1652363936) | The upstream repository states no license. Thus the MIT License of this repository does not apply to this file. |
| Basemap | [CARTO](https://carto.com/attributions) Dark Matter style, with map data from [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) | The CARTO terms apply. The OpenStreetMap data is under the Open Database License (ODbL). |
| Place search | [OpenStreetMap Nominatim](https://nominatim.org/) | [Nominatim usage policy](https://operations.osmfoundation.org/policies/nominatim/) |

The map attribution in the app shows the credits for USGS, CARTO, and OpenStreetMap.

### Place search and privacy

The search box sends your search text to OpenStreetMap Nominatim (`nominatim.openstreetmap.org`). The app sends a request only when you submit a search with the Enter key or the search button. It does not search while you type. Each browser tab sends at most one request per second. The app keeps the results for the browser session, so the same search again sends no new request. The search results show the Nominatim attribution.

Your browser also gets data from the USGS bucket on AWS and from the CARTO basemap servers. These services can see the IP address of your computer, as all web servers can.

## Limitations

- **Priority by year only.** The app does not compare the quality of surveys. A newer survey with less detail hides an older survey with more detail.
- **Survey boundaries.** Along a boundary, a narrow band can show points from both surveys.
- **Flat map.** The basemap has no terrain. In steep terrain, the points far from the center of the view can be above or below the map.
- **Water.** Lakes and rivers show few or no points, because water reflects almost no laser light.
- **Surface type names.** The files in the archive do not tell which list of class codes a survey uses. The app selects the list from the year of the survey. For a survey that does not follow the list of its year, some names in the legend can be wrong.
- **New surveys.** The survey catalog is a copy from a fixed date. A new USGS survey shows only after an update of the catalog.
- **Speed.** The app needs WebGL 2. On a phone or a computer without a graphics card, set a lower **Max points** value for a faster view.

For the technical limitations, see [ARCHITECTURE.md](docs/ARCHITECTURE.md#technical-limitations).

## Contribute

You can report a bug or ask for a feature in [GitHub Issues](https://github.com/artificial-agent/usgs-lidar-stream/issues). Open an issue before you start a large change.

Before you open a pull request, run these checks. The CI workflow runs the same checks on each pull request.

```bash
npm run lint
npm run format:check
npm run typecheck
npm test
npm run build
npm run test:e2e:offline
```

To correct the formatting, run `npm run format`. ESLint and its TypeScript parser are in the npm workspace `tools/lint`, and `npm ci` at the root installs them. The workspace uses TypeScript 6, because the TypeScript parser of ESLint needs the JavaScript API of TypeScript. The project uses TypeScript 7 for the type check.

For the design of the code, see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). For the tests and the test areas, see [docs/TESTING.md](docs/TESTING.md).

## Security

Do not report a vulnerability in a public issue. Report it in private through the **Security** tab of this repository. For the steps, see [SECURITY.md](SECURITY.md).

## License

The code is under the [MIT License](LICENSE). The license does not cover the data. See [Data and credits](#data-and-credits).
