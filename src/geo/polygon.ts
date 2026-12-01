/** 2D geometry on flat coordinates (EPSG:3857 metres). Pure functions. */

/** [minX, minY, maxX, maxY] */
export type Bbox = readonly [number, number, number, number];

/** One ring as interleaved x, y. The closing vertex may repeat the first. */
export type Ring = Float64Array;

/** An outer ring followed by its holes. */
export type Polygon = readonly Ring[];

export function bboxIntersects(a: Bbox, b: Bbox): boolean {
  return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
}

export function bboxOfRings(rings: readonly Ring[]): Bbox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of rings) {
    for (let i = 0; i < r.length; i += 2) {
      const x = r[i]!;
      const y = r[i + 1]!;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return [minX, minY, maxX, maxY];
}

/** Even-odd test over all rings of one polygon (holes included). */
export function pointInPolygon(poly: Polygon, x: number, y: number): boolean {
  let inside = false;
  for (const r of poly) {
    const n = r.length / 2;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const xi = r[i * 2]!;
      const yi = r[i * 2 + 1]!;
      const xj = r[j * 2]!;
      const yj = r[j * 2 + 1]!;
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

function segmentsIntersect(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number): boolean {
  const d1 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx);
  const d2 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
  const d3 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const d4 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
  return d1 * d2 <= 0 && d3 * d4 <= 0;
}

/** True when the polygon area and the box share at least one point. */
export function polygonIntersectsBbox(poly: Polygon, b: Bbox, polyBbox: Bbox = bboxOfRings(poly)): boolean {
  if (!bboxIntersects(polyBbox, b)) return false;
  const outer = poly[0];
  if (!outer || outer.length < 6) return false;
  // A vertex of the outer ring inside the box.
  for (let i = 0; i < outer.length; i += 2) {
    const x = outer[i]!;
    const y = outer[i + 1]!;
    if (x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3]) return true;
  }
  // The box centre inside the polygon (box inside the polygon).
  if (pointInPolygon(poly, (b[0] + b[2]) / 2, (b[1] + b[3]) / 2)) return true;
  // An outer-ring edge crosses a box edge.
  const bx = [b[0], b[2], b[2], b[0]];
  const by = [b[1], b[1], b[3], b[3]];
  const n = outer.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    for (let k = 0; k < 4; k++) {
      const l = (k + 1) % 4;
      if (segmentsIntersect(outer[j * 2]!, outer[j * 2 + 1]!, outer[i * 2]!, outer[i * 2 + 1]!, bx[k]!, by[k]!, bx[l]!, by[l]!))
        return true;
    }
  }
  return false;
}
