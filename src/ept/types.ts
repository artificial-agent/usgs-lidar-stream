/** [minX, minY, minZ, maxX, maxY, maxZ] in the EPT SRS (EPSG:3857 metres for 3DEP). */
export type Bounds3 = readonly [number, number, number, number, number, number];

export interface EptSchemaEntry {
  readonly name: string;
  readonly size: number;
  readonly type: 'signed' | 'unsigned' | 'float';
  readonly scale?: number;
  readonly offset?: number;
}

export interface EptMetadata {
  readonly bounds: Bounds3;
  readonly boundsConforming: Bounds3;
  readonly dataType: 'laszip' | 'binary' | 'zstandard';
  readonly hierarchyType: 'json';
  readonly points: number;
  readonly span: number;
  readonly schema: readonly EptSchemaEntry[];
  readonly srsHorizontal: string | null;
  readonly hasRgb: boolean;
}

/** Octree node address D-X-Y-Z. */
export interface NodeKey {
  readonly d: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/**
 * Point count per node key, as read from ept-hierarchy files.
 * A count of -1 marks a node whose children live in a separate hierarchy file.
 */
export type Hierarchy = ReadonlyMap<string, number>;
