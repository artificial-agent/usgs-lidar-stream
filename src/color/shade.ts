/**
 * Per-point hillshade for depth cues. Pure; flat loops over typed arrays.
 *
 * The points of one node go into a res x res grid of the highest z per cell
 * (the visible surface). Each cell gets a Lambert factor for a light from the
 * north-west at 45 degrees, from the central-difference gradient of the grid.
 * A point takes the factor of its cell. A flat surface keeps its full colour;
 * a slope that faces away from the light becomes darker.
 */

/** Light from azimuth 315 degrees (north-west), 45 degrees above the horizon. */
const LIGHT: readonly [number, number, number] = [-0.5, 0.5, Math.SQRT1_2];
/** Darkest factor, for a surface that faces away from the light. */
const AMBIENT = 0.3;

export function shadePoints(positions: Float32Array, res: number): Uint8Array {
  const n = positions.length / 3;
  const out = new Uint8Array(n).fill(255);
  if (n === 0 || res < 2) return out;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = positions[i * 3]!;
    const y = positions[i * 3 + 1]!;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  const size = Math.max(x1 - x0, y1 - y0);
  if (!(size > 0)) return out;
  const cell = size / res;
  const inv = 1 / cell;
  const top = new Float32Array(res * res).fill(-Infinity);
  const cellOf = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    const cx = Math.min(res - 1, Math.floor((positions[i * 3]! - x0) * inv));
    const cy = Math.min(res - 1, Math.floor((positions[i * 3 + 1]! - y0) * inv));
    const c = cy * res + cx;
    cellOf[i] = c;
    const z = positions[i * 3 + 2]!;
    if (z > top[c]!) top[c] = z;
  }
  const factor = new Uint8Array(res * res);
  const [lx, ly, lz] = LIGHT;
  for (let cy = 0; cy < res; cy++) {
    for (let cx = 0; cx < res; cx++) {
      const c = cy * res + cx;
      const z = top[c]!;
      if (z === -Infinity) continue;
      const gx = gradient(top, c, cx > 0 ? c - 1 : -1, cx < res - 1 ? c + 1 : -1, cell);
      const gy = gradient(top, c, cy > 0 ? c - res : -1, cy < res - 1 ? c + res : -1, cell);
      // Normal (-gx, -gy, 1), normalised; Lambert relative to a flat surface.
      const lambert = (-gx * lx - gy * ly + lz) / Math.sqrt(gx * gx + gy * gy + 1) / lz;
      const s = AMBIENT + (1 - AMBIENT) * Math.max(0, Math.min(1, lambert));
      factor[c] = Math.round(s * 255);
    }
  }
  for (let i = 0; i < n; i++) out[i] = factor[cellOf[i]!]!;
  return out;
}

/** dz per metre between neighbour cells a (before) and b (after); one side when the other is empty or outside. */
function gradient(top: Float32Array, c: number, a: number, b: number, cell: number): number {
  const za = a >= 0 ? top[a]! : -Infinity;
  const zb = b >= 0 ? top[b]! : -Infinity;
  const z = top[c]!;
  if (za !== -Infinity && zb !== -Infinity) return (zb - za) / (2 * cell);
  if (zb !== -Infinity) return (zb - z) / cell;
  if (za !== -Infinity) return (z - za) / cell;
  return 0;
}

/** Multiplies `size`-wide colours by the shade factors. Returns a new array. */
export function applyShade(colors: Uint8Array, shade: Uint8Array, size: number): Uint8Array {
  const out = new Uint8Array(colors.length);
  for (let i = 0; i < shade.length; i++) {
    const s = shade[i]!;
    for (let k = 0; k < size; k++) out[i * size + k] = (colors[i * size + k]! * s + 127) / 255;
  }
  return out;
}
