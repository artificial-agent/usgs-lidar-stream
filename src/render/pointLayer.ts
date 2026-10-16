import { COORDINATE_SYSTEM } from '@deck.gl/core';
import { PointCloudLayer } from '@deck.gl/layers';
import { ELEVATION_COLOR, type ElevationColorProps } from './elevationColor';

/** Binary deck.gl data for one node: typed arrays, no per-point objects. */
export interface NodeRenderData {
  readonly length: number;
  readonly attributes: {
    readonly getPosition: { readonly value: Float32Array; readonly size: 3 };
    readonly getColor: { readonly value: Uint8Array; readonly size: 3; readonly normalized: true };
  };
}

export function nodeRenderData(positions: Float32Array, colors: Uint8Array): NodeRenderData {
  return {
    length: positions.length / 3,
    attributes: {
      getPosition: { value: positions, size: 3 },
      getColor: { value: colors, size: 3, normalized: true },
    },
  };
}

/** Prefix of the layer id of a node; the rest is the node key `${projectId}/${key}`. */
export const NODE_LAYER_PREFIX = 'node-';

export interface NodeLayerProps {
  readonly gkey: string;
  readonly origin: readonly [number, number];
  readonly data: NodeRenderData;
  readonly pointSize: number;
  readonly zShift: number;
  readonly elevation: ElevationColorProps;
}

/**
 * One layer per octree node. Positions are metres from the node origin
 * (METER_OFFSETS keeps float32 precision); `zShift` moves the whole scene
 * vertically on the GPU, so a new shift needs no new buffers.
 */
export function nodeLayer(p: NodeLayerProps): PointCloudLayer {
  return new PointCloudLayer({
    id: `${NODE_LAYER_PREFIX}${p.gkey}`,
    data: p.data,
    coordinateSystem: COORDINATE_SYSTEM.METER_OFFSETS,
    coordinateOrigin: [p.origin[0], p.origin[1], 0],
    modelMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, p.zShift, 1],
    getNormal: [0, 0, 1],
    pointSize: p.pointSize,
    sizeUnits: 'pixels',
    material: false,
    pickable: true,
    extensions: [ELEVATION_COLOR],
    ...p.elevation,
  });
}
