/** Spherical (web) Mercator, EPSG:3857. */
export const EARTH_RADIUS = 6378137;
const DEG = 180 / Math.PI;

export function mercatorToLngLat(x: number, y: number): [number, number] {
  return [(x / EARTH_RADIUS) * DEG, (2 * Math.atan(Math.exp(y / EARTH_RADIUS)) - Math.PI / 2) * DEG];
}

export function lngToMercatorX(lng: number): number {
  return (lng / DEG) * EARTH_RADIUS;
}

export function latToMercatorY(lat: number): number {
  return Math.log(Math.tan(Math.PI / 4 + lat / DEG / 2)) * EARTH_RADIUS;
}

export function lngLatToMercator(lng: number, lat: number): [number, number] {
  return [lngToMercatorX(lng), latToMercatorY(lat)];
}

/**
 * Ground metres per EPSG:3857 metre at a latitude.
 * EPSG:3857 stretches distances by 1/cos(lat), so true metres = mercator metres * cos(lat).
 */
export function groundScale(latDeg: number): number {
  return Math.cos(latDeg / DEG);
}
