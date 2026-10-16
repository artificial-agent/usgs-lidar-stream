/** The message over the map for the current state, or null. Pure. */

export type CatalogState = { readonly status: 'loading' } | { readonly status: 'failed'; readonly message: string } | { readonly status: 'ready' };

export interface NoticeInput {
  readonly catalog: CatalogState;
  readonly zoom: number;
  readonly minZoom: number;
  readonly activeProjects: number;
  readonly pointsRendered: number;
  readonly retryPending: number;
  readonly inFlight: number;
}

export interface Notice {
  readonly text: string;
  /** True: show a Retry button (the project index failed). */
  readonly retry: boolean;
}

export function viewNotice(s: NoticeInput): Notice | null {
  if (s.catalog.status === 'loading') return { text: 'Loading the project index...', retry: false };
  if (s.catalog.status === 'failed') return { text: `The project index did not load (${s.catalog.message}).`, retry: true };
  if (s.zoom < s.minZoom) return { text: 'Zoom in to load points. The outlines show the LiDAR projects and their year.', retry: false };
  if (s.activeProjects === 0) return { text: 'No 3DEP LiDAR in this view.', retry: false };
  if (s.pointsRendered === 0 && s.retryPending > 0 && s.inFlight === 0) return { text: 'The LiDAR server does not answer. The viewer tries again.', retry: false };
  return null;
}
