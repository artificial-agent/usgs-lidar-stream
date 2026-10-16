/** Text for the point under the cursor. Pure. */

export interface PointInfo {
  readonly lng: number;
  readonly lat: number;
  /** Elevation in metres, as stored in the project (3DEP: usually NAVD88). */
  readonly z: number;
  readonly classCode: number;
  readonly className: string;
  readonly project: string;
  readonly year: number | null;
}

export function formatLatLng(lng: number, lat: number): string {
  return `${Math.abs(lat).toFixed(5)} ${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lng).toFixed(5)} ${lng >= 0 ? 'E' : 'W'}`;
}

export function formatPointInfo(p: PointInfo): string[] {
  return [formatLatLng(p.lng, p.lat), `Elevation ${p.z.toFixed(1)} m (${(p.z * 3.28084).toFixed(0)} ft)`, `Class ${p.classCode}: ${p.className}`, `${p.project} (${p.year ?? 'year unknown'})`];
}

export function formatProjectInfo(name: string, year: number | null, count: number): string[] {
  return [name, `Acquired ${year ?? 'year unknown'}`, `${(count / 1e9).toFixed(2)} billion points`];
}
