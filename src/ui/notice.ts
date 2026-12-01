/** The message over the map for the current state, or null. Pure. */

export type CatalogState =
  { readonly status: 'loading' } | { readonly status: 'failed'; readonly message: string } | { readonly status: 'ready' };

export interface NoticeInput {
  readonly catalog: CatalogState;
  readonly zoom: number;
  readonly minZoom: number;
  readonly activeProjects: number;
  readonly pointsRendered: number;
  readonly retryPending: number;
  readonly inFlight: number;
  /** True when the survey outlines show. */
  readonly footprints: boolean;
}

/** What the button of a notice does. */
export type NoticeAction = 'retry' | 'zoom-in' | 'nearest';

/** Button text per action. */
export const NOTICE_ACTION_LABEL: Readonly<Record<NoticeAction, string>> = {
  retry: 'Try again',
  'zoom-in': 'Zoom in to see points',
  nearest: 'Go to the nearest survey',
};

export interface Notice {
  readonly text: string;
  /** The button of the notice, or null for no button. */
  readonly action: NoticeAction | null;
  /** Technical detail for the tooltip (an error message), or ''. */
  readonly detail: string;
}

const notice = (text: string, action: NoticeAction | null = null, detail = ''): Notice => ({ text, action, detail });

export function viewNotice(s: NoticeInput): Notice | null {
  if (s.catalog.status === 'loading') return notice('Loading the list of surveys…');
  if (s.catalog.status === 'failed') return notice('The list of surveys did not load. Check the connection.', 'retry', s.catalog.message);
  if (s.zoom < s.minZoom)
    return notice(s.footprints ? 'Zoom in to see the 3D points. Each outline is one survey.' : 'Zoom in to see the 3D points.', 'zoom-in');
  if (s.activeProjects === 0) return notice('No laser scan survey covers this place.', 'nearest');
  if (s.pointsRendered === 0 && s.retryPending > 0 && s.inFlight === 0)
    return notice('The data server does not answer. The viewer tries again.');
  return null;
}
