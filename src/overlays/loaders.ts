import { gpx, kml } from '@tmcw/togeojson';
import { fromArrayBuffer } from 'geotiff';
import proj4 from 'proj4';
import { mercatorToLngLat } from '../geo/mercator';
import { buildMagmaLut } from '../color/colormap';
import { colorizeRaster, rasterRange, type Quad, type RasterValues } from './costmap';
import { extractTrajectories, type Trajectory } from './trajectory';

/** File readers for overlays. These touch the DOM and the file system, so they stay out of the pure modules. */

export function parseTrajectoryText(fileName: string, text: string): Trajectory[] {
  const lower = fileName.toLowerCase();
  const base = fileName.replace(/\.[^.]+$/, '');
  if (lower.endsWith('.kml') || lower.endsWith('.gpx')) {
    const doc = new DOMParser().parseFromString(text, 'text/xml');
    if (doc.getElementsByTagName('parsererror').length > 0) throw new Error(`${fileName}: XML parse error`);
    return extractTrajectories(lower.endsWith('.kml') ? kml(doc) : gpx(doc), base);
  }
  return extractTrajectories(JSON.parse(text) as unknown, base);
}

/** proj4 definition for the CRS codes this viewer reprojects, or null when unsupported. */
export function proj4DefForEpsg(epsg: number): string | null {
  if (epsg === 4326 || epsg === 4269) return '+proj=longlat +datum=WGS84 +no_defs';
  if (epsg >= 32601 && epsg <= 32660) return `+proj=utm +zone=${epsg - 32600} +datum=WGS84 +units=m +no_defs`;
  if (epsg >= 32701 && epsg <= 32760) return `+proj=utm +zone=${epsg - 32700} +south +datum=WGS84 +units=m +no_defs`;
  if (epsg >= 26901 && epsg <= 26923) return `+proj=utm +zone=${epsg - 26900} +datum=NAD83 +units=m +no_defs`;
  return null;
}

export interface Costmap {
  readonly name: string;
  /** Coloured pixels, row 0 at the top; nodata is transparent. */
  readonly rgba: Uint8ClampedArray;
  readonly corners: Quad;
  readonly range: readonly [number, number];
  readonly epsg: number;
  readonly width: number;
  readonly height: number;
}

/** Reads band 1 of a north-up GeoTIFF in EPSG:4326, 4269, 3857, or a WGS84/NAD83 UTM zone. */
export async function loadCostmap(name: string, buf: ArrayBuffer): Promise<Costmap> {
  const tiff = await fromArrayBuffer(buf);
  const img = await tiff.getImage();
  const keys = img.getGeoKeys() ?? {};
  const projected: unknown = keys.ProjectedCSTypeGeoKey;
  const geographic: unknown = keys.GeographicTypeGeoKey;
  const epsg = typeof projected === 'number' && projected !== 32767 ? projected : typeof geographic === 'number' ? geographic : 4326;
  const [minX, minY, maxX, maxY] = img.getBoundingBox() as [number, number, number, number];
  let toLngLat: (x: number, y: number) => [number, number];
  if (epsg === 3857 || epsg === 900913) {
    toLngLat = (x, y) => mercatorToLngLat(x, y);
  } else {
    const def = proj4DefForEpsg(epsg);
    if (!def) throw new Error(`${name}: EPSG:${epsg} is not supported; reproject to EPSG:4326, EPSG:3857 or UTM`);
    const conv = proj4(def, 'EPSG:4326');
    toLngLat = (x, y) => conv.forward([x, y]) as [number, number];
  }
  const raster = await img.readRasters({ samples: [0], interleave: true });
  const values = raster as unknown as RasterValues;
  const nodata = img.getGDALNoData();
  const range = rasterRange(values, nodata, 0.02, 0.98);
  if (!range) throw new Error(`${name}: raster has no valid cells`);
  const width = img.getWidth();
  const height = img.getHeight();
  return {
    name,
    rgba: colorizeRaster(values, nodata, range, buildMagmaLut()),
    corners: [toLngLat(minX, minY), toLngLat(minX, maxY), toLngLat(maxX, maxY), toLngLat(maxX, minY)],
    range,
    epsg,
    width,
    height,
  };
}
