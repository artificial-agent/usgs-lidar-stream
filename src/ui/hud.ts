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

/** A count in plain words: `4.2 billion`, `5.0 million`, `829,000`, `27,900`, `500`. Pure. */
export function formatCount(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} billion`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} million`;
  if (n >= 1000) {
    // Three significant digits: the exact number changes too often to read.
    const step = 10 ** (Math.floor(Math.log10(n)) - 2);
    return (Math.round(n / step) * step).toLocaleString('en-US');
  }
  return String(Math.round(n));
}

export interface StatusInput {
  readonly pointsRendered: number;
  /** Surveys that the shown points come from. */
  readonly surveys: number;
  /** Requests in flight (point data, survey metadata and hierarchy files). */
  readonly loading: number;
  readonly retryPending: number;
  /** True when a notice over the map already explains the state. */
  readonly noticeShown: boolean;
}

/**
 * The state that the status line shows. Screen readers hear a message only
 * when the state changes, not on each new count.
 */
export type StatusState = 'hidden' | 'loading' | 'updating' | 'ready' | 'retry' | 'empty';

export interface ViewStatus {
  readonly state: StatusState;
  /** The visible text; '' hides the line. */
  readonly text: string;
}

/** The status line for users. Pure. */
export function viewStatus(s: StatusInput): ViewStatus {
  if (s.noticeShown) return { state: 'hidden', text: '' };
  if (s.pointsRendered === 0) {
    if (s.loading > 0) return { state: 'loading', text: 'Loading points…' };
    if (s.retryPending > 0) return { state: 'retry', text: 'Waiting for the data server…' };
    return { state: 'empty', text: 'No points in this view.' };
  }
  const text = `${formatCount(s.pointsRendered)} points from ${s.surveys} survey${s.surveys === 1 ? '' : 's'}`;
  if (s.retryPending > 0 && s.loading === 0) return { state: 'retry', text: `${text}. Some parts did not load yet; trying again.` };
  // More points on the way: the progress bar shows it; screen readers wait for 'ready'.
  return { state: s.loading > 0 ? 'updating' : 'ready', text };
}

/** The message for screen readers when the status state changes to `s`; '' for no message. Pure. */
export function statusAnnouncement(s: ViewStatus): string {
  switch (s.state) {
    case 'loading':
      return 'Loading points.';
    case 'ready':
      return `Loaded ${s.text}.`;
    case 'retry':
      return 'Some data did not load. Trying again.';
    case 'empty':
      return s.text;
    case 'updating':
    case 'hidden':
      return '';
  }
}
