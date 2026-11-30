import type { Layer } from '@deck.gl/core';
import { PathLayer, SolidPolygonLayer } from '@deck.gl/layers';
import { TIMING } from '../config';
import { placed, type LoadedNode } from '../engine/engine';
import { lngLatToMercator } from '../geo/mercator';
import { bboxIntersects, type Bbox } from '../geo/polygon';
import { costmapCells, type CellMesh } from './costmap';
import { buildHeightGrid, drapeLine, fillHoles, sampleHeight, type HeightGrid } from './drape';
import type { Costmap } from './loaders';
import { trajectoriesBounds, type Trajectory } from './trajectory';

interface PathDatum {
  readonly name: string;
  readonly path: Float64Array;
}

const nodeBox = (n: LoadedNode): Bbox => [n.bounds[0], n.bounds[1], n.bounds[3], n.bounds[4]];

/** Height grid of the loaded points over a box, with holes filled; null when no node meets the box. */
function heightGridOver(nodes: readonly LoadedNode[], box: Bbox, maxCells: number): HeightGrid | null {
  const near = nodes.filter((n) => bboxIntersects(nodeBox(n), box));
  if (near.length === 0) return null;
  return fillHoles(buildHeightGrid(near.map(placed), box, Math.max(2, Math.max(box[2] - box[0], box[3] - box[1]) / maxCells)), 64);
}

/**
 * Trajectory and costmap overlays, draped on the loaded points. Owns the
 * overlay state; the drape and the costmap heights follow the points at most
 * once a second, and the layer data is rebuilt only when its inputs change.
 */
export class OverlayController {
  private trajectories: Trajectory[] = [];
  private draped: (Float64Array | null)[] = [];
  private drapeVersion = 0;
  private drapeAt = -Infinity;
  private costmap: Costmap | null = null;
  private costmapGrid: HeightGrid | null = null;
  private costmapGridVersion = 0;
  private costmapGridAt = -Infinity;
  private mesh: { mesh: CellMesh; zShift: number; gridVersion: number } | null = null;
  private paths: { data: PathDatum[]; zShift: number; drapeVersion: number } | null = null;
  // The layers and the costmap data object stay the same while their inputs do:
  // a new data object makes deck.gl compute all buffers again.
  private pathLayer: { data: PathDatum[]; layer: Layer } | null = null;
  private costmapData: { mesh: CellMesh; data: unknown } | null = null;
  private costmapLayerCache: { mesh: CellMesh; opacity: number; layer: Layer } | null = null;

  get hasTrajectories(): boolean {
    return this.trajectories.length > 0;
  }

  get costmapInfo(): Costmap | null {
    return this.costmap;
  }

  /** [west, south, east, north] of the trajectories, or null. */
  trajectoryBounds(): [number, number, number, number] | null {
    return trajectoriesBounds(this.trajectories);
  }

  setTrajectories(t: Trajectory[], nodes: readonly LoadedNode[], now: number): void {
    this.trajectories = t;
    this.draped = t.map(() => null);
    this.drapeVersion++;
    this.update(nodes, now, true);
  }

  setCostmap(c: Costmap, nodes: readonly LoadedNode[], now: number): void {
    this.costmap = c;
    this.costmapGrid = null;
    this.costmapGridVersion++;
    this.update(nodes, now, true);
  }

  clear(): void {
    this.trajectories = [];
    this.draped = [];
    this.drapeVersion++;
    this.costmap = null;
    this.costmapGrid = null;
    this.mesh = null;
    this.pathLayer = null;
    this.costmapData = null;
    this.costmapLayerCache = null;
  }

  /** Text that describes the loaded overlays, in plain words. */
  info(): string {
    const parts: string[] = [];
    const t = this.trajectories;
    if (t.length) {
      const points = t.reduce((a, x) => a + x.coords.length / 2, 0);
      parts.push(`GPS track: ${t.length} line${t.length === 1 ? '' : 's'}, ${points.toLocaleString('en-US')} points.`);
    }
    const c = this.costmap;
    if (c) parts.push(`Cost map: ${c.width} × ${c.height} cells.`);
    return parts.join(' ');
  }

  /** Drapes the overlays on the loaded points; at most once a second unless forced. */
  update(nodes: readonly LoadedNode[], now: number, force = false): void {
    if (nodes.length === 0) return;
    if (this.trajectories.length > 0 && (force || now - this.drapeAt >= TIMING.drapeIntervalMs)) {
      this.drapeAt = now;
      const b = trajectoriesBounds(this.trajectories);
      if (b) {
        const [x0, y0] = lngLatToMercator(b[0], b[1]);
        const [x1, y1] = lngLatToMercator(b[2], b[3]);
        const grid = heightGridOver(nodes, [x0 - 100, y0 - 100, x1 + 100, y1 + 100], 1024);
        if (grid) {
          this.draped = this.trajectories.map((t) => drapeLine(t.coords, grid, 1.5));
          this.drapeVersion++;
        }
      }
    }
    const c = this.costmap;
    if (c && (force || now - this.costmapGridAt >= TIMING.drapeIntervalMs)) {
      this.costmapGridAt = now;
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      for (const [lng, lat] of c.corners) {
        const [x, y] = lngLatToMercator(lng, lat);
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x);
        y1 = Math.max(y1, y);
      }
      const grid = heightGridOver(nodes, [x0, y0, x1, y1], 512);
      if (grid) {
        this.costmapGrid = grid;
        this.costmapGridVersion++;
      }
    }
  }

  layers(zShift: number, costmapOpacity: number): Layer[] {
    const out: Layer[] = [];
    const cm = this.costmapLayer(zShift, costmapOpacity);
    if (cm) out.push(cm);
    if (this.trajectories.length > 0) out.push(this.trajectoryLayer(zShift));
    return out;
  }

  private trajectoryLayer(zShift: number): Layer {
    const data = this.pathData(zShift);
    if (this.pathLayer?.data === data) return this.pathLayer.layer;
    const layer = new PathLayer<PathDatum>({
      id: 'trajectories',
      data,
      positionFormat: 'XYZ',
      // PathLayer reads a flat typed array as one path; its accessor type only names nested arrays.
      getPath: (d) => d.path as unknown as number[],
      // Cyan: apart from the magma costmap and the viridis points.
      getColor: [0, 240, 255, 255],
      getWidth: 4,
      widthUnits: 'pixels',
      jointRounded: true,
      capRounded: true,
      billboard: true,
      // Always visible, also under a forest canopy.
      parameters: { depthCompare: 'always' },
    });
    this.pathLayer = { data, layer };
    return layer;
  }

  private pathData(zShift: number): PathDatum[] {
    const hit = this.paths;
    if (hit && hit.zShift === zShift && hit.drapeVersion === this.drapeVersion) return hit.data;
    const data = this.trajectories.map((t, i) => {
      const d = this.draped[i];
      const n = t.coords.length / 2;
      const path = new Float64Array(n * 3);
      for (let k = 0; k < n; k++) {
        path[k * 3] = t.coords[k * 2]!;
        path[k * 3 + 1] = t.coords[k * 2 + 1]!;
        // Without a drape (no points yet), the line lies on the reference ground.
        path[k * 3 + 2] = d ? d[k * 3 + 2]! + zShift : 0;
      }
      return { name: t.name, path };
    });
    this.paths = { data, zShift, drapeVersion: this.drapeVersion };
    return data;
  }

  private costmapLayer(zShift: number, opacity: number): Layer | null {
    const c = this.costmap;
    if (!c) return null;
    if (!this.mesh || this.mesh.zShift !== zShift || this.mesh.gridVersion !== this.costmapGridVersion) {
      const grid = this.costmapGrid;
      // Half a metre above the ground; on the reference ground where no point has loaded yet.
      const heightAt = (lng: number, lat: number): number => {
        const [x, y] = lngLatToMercator(lng, lat);
        const h = grid ? sampleHeight(grid, x, y) : NaN;
        return (Number.isNaN(h) ? -zShift : h) + zShift + 0.5;
      };
      this.mesh = { mesh: costmapCells(c.rgba, c.width, c.height, c.corners, 256, heightAt), zShift, gridVersion: this.costmapGridVersion };
    }
    const m = this.mesh.mesh;
    const hit = this.costmapLayerCache;
    if (hit && hit.mesh === m && hit.opacity === opacity) return hit.layer;
    // Binary polygon data: deck.gl accepts { length, startIndices, attributes }, which its data type does not name.
    if (this.costmapData?.mesh !== m) {
      this.costmapData = {
        mesh: m,
        data: { length: m.length, startIndices: m.startIndices, attributes: { getPolygon: { value: m.positions, size: 3 }, getFillColor: { value: m.colors, size: 4, normalized: true } } },
      };
    }
    const layer = new SolidPolygonLayer({
      id: 'costmap',
      data: this.costmapData.data as never,
      positionFormat: 'XYZ',
      _normalize: false,
      extruded: false,
      opacity,
      // Drawn over the points: a costmap is read, not occluded.
      parameters: { depthCompare: 'always', depthWriteEnabled: false },
    });
    this.costmapLayerCache = { mesh: m, opacity, layer };
    return layer;
  }
}
