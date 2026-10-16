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
