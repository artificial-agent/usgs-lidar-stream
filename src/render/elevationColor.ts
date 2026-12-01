import { LayerExtension, type Layer } from '@deck.gl/core';
import { ELEVATION_RAMP_START } from '../color/colormap';

/**
 * Elevation colour on the GPU. The vertex shader maps the point z (metres, as
 * stored; the scene z shift is in the model matrix) through viridis over a
 * uniform range (from ELEVATION_RAMP_START on, as the legend table) and
 * multiplies it by the red channel of the point colour,
 * which carries the hillshade factor. A new colour range is then one uniform
 * update, not a recolour of every point on the CPU.
 *
 * The viridis polynomial is a degree-7 least-squares fit to the matplotlib
 * table (largest error 2.6 of 255 per channel).
 */

export interface ElevationColorProps {
  /** [zMin, zMax] in metres. */
  readonly elevationRange: readonly [number, number];
  /** False: the layer keeps its own colours. */
  readonly elevationColor: boolean;
}

const uniformBlock = /* glsl */ `\
layout(std140) uniform elevationColorUniforms {
  float zMin;
  float zMax;
  float enabled;
} elevationColor;
`;

const viridisGlsl = /* glsl */ `\
vec3 elevationColor_viridis(float t) {
  const vec3 c0 = vec3(0.256623, 0.003954, 0.322928);
  const vec3 c1 = vec3(1.16178, 1.503667, 1.962264);
  const vec3 c2 = vec3(-14.789441, -1.25597, -7.803977);
  const vec3 c3 = vec3(76.314576, 2.470643, 24.885229);
  const vec3 c4 = vec3(-217.080063, -8.553655, -65.250356);
  const vec3 c5 = vec3(326.813784, 19.003772, 110.515797);
  const vec3 c6 = vec3(-238.180554, -19.028592, -100.801995);
  const vec3 c7 = vec3(66.499565, 6.762904, 36.306886);
  return clamp(c0 + t * (c1 + t * (c2 + t * (c3 + t * (c4 + t * (c5 + t * (c6 + t * c7)))))), 0.0, 1.0);
}
`;

const elevationColorModule = {
  name: 'elevationColor',
  vs: `${uniformBlock}\n${viridisGlsl}`,
  uniformTypes: { zMin: 'f32', zMax: 'f32', enabled: 'f32' },
} as const;

const injection = /* glsl */ `\
  if (elevationColor.enabled > 0.5) {
    float t = clamp((geometry.worldPosition.z - elevationColor.zMin) / max(elevationColor.zMax - elevationColor.zMin, 0.001), 0.0, 1.0);
    color.rgb = elevationColor_viridis(${ELEVATION_RAMP_START.toFixed(4)} + ${(1 - ELEVATION_RAMP_START).toFixed(4)} * t) * color.r;
  }
`;

export class ElevationColorExtension extends LayerExtension {
  static override defaultProps = { elevationRange: [0, 1], elevationColor: false };
  static override extensionName = 'ElevationColorExtension';

  override getShaders(): unknown {
    return { modules: [elevationColorModule], inject: { 'vs:DECKGL_FILTER_COLOR': injection } };
  }

  override draw(this: Layer): void {
    // The extension props are not in the base layer prop type; defaultProps guarantees them.
    const p = this.props as unknown as ElevationColorProps;
    this.setShaderModuleProps({
      elevationColor: { zMin: p.elevationRange[0], zMax: p.elevationRange[1], enabled: p.elevationColor ? 1 : 0 },
    });
  }
}

/** One shared instance: a new instance per layer would rebuild the shader. */
export const ELEVATION_COLOR = new ElevationColorExtension();
