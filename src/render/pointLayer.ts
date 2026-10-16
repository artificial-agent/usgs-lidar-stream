import { COORDINATE_SYSTEM } from '@deck.gl/core';
import { PointCloudLayer } from '@deck.gl/layers';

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

/**
 * One layer per octree node. Positions are metres from the node origin
 * (METER_OFFSETS keeps float32 precision); `zShift` moves the whole scene
 * vertically on the GPU, so a new shift needs no new buffers.
 */
export function nodeLayer(id: string, origin: readonly [number, number], data: NodeRenderData, pointSize: number, zShift: number): PointCloudLayer {
  return new PointCloudLayer({
    id: `node-${id}`,
    data,
    coordinateSystem: COORDINATE_SYSTEM.METER_OFFSETS,
    coordinateOrigin: [origin[0], origin[1], 0],
    modelMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, zShift, 1],
    getNormal: [0, 0, 1],
    pointSize,
    sizeUnits: 'pixels',
    material: false,
  });
}
