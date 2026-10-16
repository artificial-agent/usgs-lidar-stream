/** Trajectory extraction from GeoJSON. Pure. */

export interface Trajectory {
  readonly name: string;
  /** lng, lat interleaved (WGS84). */
  readonly coords: Float64Array;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function lineFrom(coords: unknown): Float64Array | null {
  if (!Array.isArray(coords) || coords.length < 2) return null;
  const out = new Float64Array(coords.length * 2);
  for (let i = 0; i < coords.length; i++) {
    const c: unknown = coords[i];
    if (!Array.isArray(c) || typeof c[0] !== 'number' || typeof c[1] !== 'number') return null;
    out[i * 2] = c[0];
    out[i * 2 + 1] = c[1];
  }
  return out;
}

/**
 * Lines from a GeoJSON object: every LineString and MultiLineString part.
 * Point features that carry no line (a GPS log stored as points) join into one
 * line in file order.
 */
export function extractTrajectories(json: unknown, fallbackName: string): Trajectory[] {
  const features: unknown[] = isRecord(json) && json.type === 'FeatureCollection' && Array.isArray(json.features)
    ? json.features
    : isRecord(json) && json.type === 'Feature'
      ? [json]
      : isRecord(json) && typeof json.type === 'string'
        ? [{ type: 'Feature', properties: {}, geometry: json }]
        : [];
  const out: Trajectory[] = [];
  const points: number[] = [];
  features.forEach((f, i) => {
    if (!isRecord(f) || !isRecord(f.geometry)) return;
    const g = f.geometry;
    const props = isRecord(f.properties) ? f.properties : {};
    const name = typeof props.name === 'string' ? props.name : `${fallbackName} ${i + 1}`;
    if (g.type === 'LineString') {
      const l = lineFrom(g.coordinates);
      if (l) out.push({ name, coords: l });
    } else if (g.type === 'MultiLineString' && Array.isArray(g.coordinates)) {
      g.coordinates.forEach((part: unknown, k: number) => {
        const l = lineFrom(part);
        if (l) out.push({ name: `${name} part ${k + 1}`, coords: l });
      });
    } else if (g.type === 'Point' && Array.isArray(g.coordinates) && typeof g.coordinates[0] === 'number' && typeof g.coordinates[1] === 'number') {
      points.push(g.coordinates[0], g.coordinates[1]);
    }
  });
  if (points.length >= 4) out.push({ name: `${fallbackName} points`, coords: Float64Array.from(points) });
  return out;
}

/** [west, south, east, north] of all trajectories, or null when empty. */
export function trajectoriesBounds(ts: readonly Trajectory[]): [number, number, number, number] | null {
  let w = Infinity;
  let s = Infinity;
  let e = -Infinity;
  let n = -Infinity;
  for (const t of ts) {
    for (let i = 0; i < t.coords.length; i += 2) {
      w = Math.min(w, t.coords[i]!);
      e = Math.max(e, t.coords[i]!);
      s = Math.min(s, t.coords[i + 1]!);
      n = Math.max(n, t.coords[i + 1]!);
    }
  }
  return Number.isFinite(w) ? [w, s, e, n] : null;
}
