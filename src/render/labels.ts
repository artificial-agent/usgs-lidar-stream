/** Screen-space label placement without overlaps. Pure. */

export interface LabelCandidate {
  /** Screen position of the label centre, pixels. */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** Higher places first. */
  readonly priority: number;
}

export interface LabelPolicy {
  /** Most labels on screen. */
  readonly max: number;
  /** Free pixels around each label. */
  readonly gap: number;
  /** A footprint gets a label only when its box on screen has at least this area, px². */
  readonly minArea: number;
  /** True: the label holds the survey name and year; false: the year only. */
  readonly names: boolean;
}

/**
 * How many survey labels to show at a zoom. Far out, the footprints are small
 * and the labels would cover the place names of the basemap: few labels, far
 * apart, on large footprints only. Pure.
 */
export function labelPolicy(zoom: number): LabelPolicy {
  if (zoom < 6) return { max: 6, gap: 60, minArea: 160 * 160, names: false };
  if (zoom < 7.5) return { max: 12, gap: 44, minArea: 110 * 110, names: false };
  if (zoom < 9) return { max: 24, gap: 20, minArea: 90 * 90, names: true };
  return { max: 40, gap: 8, minArea: 0, names: true };
}

/**
 * Indices of the candidates to show: in priority order, each label that is
 * on screen and does not overlap a placed label (with `gap` pixels between).
 */
export function placeLabels(c: readonly LabelCandidate[], screenW: number, screenH: number, gap: number, max: number): number[] {
  const order = c.map((_, i) => i).sort((a, b) => c[b]!.priority - c[a]!.priority || a - b);
  const placed: number[] = [];
  const boxes: [number, number, number, number][] = [];
  for (const i of order) {
    if (placed.length >= max) break;
    const l = c[i]!;
    const x0 = l.x - l.width / 2 - gap;
    const x1 = l.x + l.width / 2 + gap;
    const y0 = l.y - l.height / 2 - gap;
    const y1 = l.y + l.height / 2 + gap;
    if (x1 < 0 || y1 < 0 || x0 > screenW || y0 > screenH) continue;
    if (boxes.some((b) => x0 < b[2] && x1 > b[0] && y0 < b[3] && y1 > b[1])) continue;
    boxes.push([x0, y0, x1, y1]);
    placed.push(i);
  }
  return placed;
}
