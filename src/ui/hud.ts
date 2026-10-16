export interface HudInput {
  readonly pointsRendered: number;
  readonly pointsResident: number;
  readonly pointBudget: number;
  readonly nodesRendered: number;
  readonly nodesResident: number;
  readonly inFlight: number;
  readonly hierarchyInFlight: number;
  readonly retryPending: number;
  readonly bytesFetched: number;
  readonly pointsHidden: number;
  readonly nodesSkipped: number;
  readonly bufferBytes: number;
  readonly jsHeapBytes: number | null;
  readonly fps: number;
  readonly firstPointsMs: number | null;
  readonly zoom: number;
  readonly minZoom: number;
  readonly activeProjects: readonly string[];
  readonly projectsLoading: number;
  readonly zShift: number;
  readonly errors: readonly string[];
}

const mb = (b: number): string => `${(b / 1e6).toFixed(0)} MB`;
const pts = (n: number): string => (n >= 1e6 ? `${(n / 1e6).toFixed(2)} M` : n.toLocaleString('en-US'));

/** Plain-text HUD. Pure. */
export function formatHud(h: HudInput): string {
  const lines = [
    `points     ${pts(h.pointsRendered)} shown / ${pts(h.pointsResident)} cached / ${pts(h.pointBudget)} budget`,
    `nodes      ${h.nodesRendered} shown / ${h.nodesResident} cached`,
    `in flight  ${h.inFlight} nodes, ${h.hierarchyInFlight} hierarchy, ${h.retryPending} waiting for retry`,
    `fetched    ${mb(h.bytesFetched)}`,
    `overlap    ${pts(h.pointsHidden)} pts hidden under newer data, ${h.nodesSkipped} nodes skipped`,
    `memory     ${mb(h.bufferBytes)} point buffers, ${h.jsHeapBytes === null ? 'heap n/a' : `${mb(h.jsHeapBytes)} JS heap`}`,
    `fps        ${h.fps.toFixed(0)}    first points ${h.firstPointsMs === null ? '-' : `${(h.firstPointsMs / 1000).toFixed(1)} s`}`,
    `zoom       ${h.zoom.toFixed(1)}    ground ref ${(-h.zShift).toFixed(0)} m`,
  ];
  if (h.zoom < h.minZoom) {
    lines.push(`projects   zoom in to ${h.minZoom} to stream points`);
  } else {
    lines.push(`projects   ${h.activeProjects.length} active${h.projectsLoading ? `, ${h.projectsLoading} loading` : ''}`);
    for (const p of h.activeProjects.slice(0, 6)) lines.push(`  ${p}`);
    if (h.activeProjects.length > 6) lines.push(`  +${h.activeProjects.length - 6} more`);
  }
  for (const e of h.errors.slice(-2)) lines.push(`warning    ${e.length > 90 ? `${e.slice(0, 87)}...` : e}`);
  return lines.join('\n');
}

export interface StatusInput {
  readonly pointsRendered: number;
  readonly projects: number;
  readonly inFlight: number;
  readonly retryPending: number;
  readonly streaming: boolean;
}

/** One status line for users. Pure. */
export function formatStatus(s: StatusInput): string {
  if (!s.streaming) return 'Overview: project outlines';
  const parts = [`${pts(s.pointsRendered)} points`, `${s.projects} project${s.projects === 1 ? '' : 's'}`];
  if (s.inFlight > 0) parts.push(`loading ${s.inFlight} tile${s.inFlight === 1 ? '' : 's'}`);
  if (s.retryPending > 0) parts.push(`${s.retryPending} waiting for retry`);
  if (s.inFlight === 0 && s.retryPending === 0) parts.push('complete');
  return parts.join(' | ');
}
