/**
 * Colour lookup tables and per-point colouring. Pure functions over typed arrays.
 */

/** 256-entry RGB table, 768 bytes. */
export type ColorLut = Uint8Array;

/** matplotlib `_viridis_data` (CC0), 256 RGB entries rounded to 8 bits, as hex. */
const VIRIDIS_HEX =
  '44015444025645045745055946075a46085c460a5d460b5e470d60470e61471063471164471365481467481668481769' +
  '48186a481a6c481b6d481c6e481d6f481f70482071482173482374482475482576482677482878482979472a7a472c7a' +
  '472d7b472e7c472f7d46307e46327e46337f463480453581453781453882443983443a83443b84433d84433e85423f85' +
  '4240864241864142874144874045884046883f47883f48893e49893e4a893e4c8a3d4d8a3d4e8a3c4f8a3c508b3b518b' +
  '3b528b3a538b3a548c39558c39568c38588c38598c375a8c375b8d365c8d365d8d355e8d355f8d34608d34618d33628d' +
  '33638d32648e32658e31668e31678e31688e30698e306a8e2f6b8e2f6c8e2e6d8e2e6e8e2e6f8e2d708e2d718e2c718e' +
  '2c728e2c738e2b748e2b758e2a768e2a778e2a788e29798e297a8e297b8e287c8e287d8e277e8e277f8e27808e26818e' +
  '26828e26828e25838e25848e25858e24868e24878e23888e23898e238a8d228b8d228c8d228d8d218e8d218f8d21908d' +
  '21918c20928c20928c20938c1f948c1f958b1f968b1f978b1f988b1f998a1f9a8a1e9b8a1e9c891e9d891f9e891f9f88' +
  '1fa0881fa1881fa1871fa28720a38620a48621a58521a68522a78522a88423a98324aa8325ab8225ac8226ad8127ad81' +
  '28ae8029af7f2ab07f2cb17e2db27d2eb37c2fb47c31b57b32b67a34b67935b77937b87838b9773aba763bbb753dbc74' +
  '3fbc7340bd7242be7144bf7046c06f48c16e4ac16d4cc26c4ec36b50c46a52c56954c56856c66758c7655ac8645cc863' +
  '5ec96260ca6063cb5f65cb5e67cc5c69cd5b6ccd5a6ece5870cf5773d05675d05477d1537ad1517cd2507fd34e81d34d' +
  '84d44b86d54989d5488bd6468ed64590d74393d74195d84098d83e9bd93c9dd93ba0da39a2da37a5db36a8db34aadc32' +
  'addc30b0dd2fb2dd2db5de2bb8de29bade28bddf26c0df25c2df23c5e021c8e020cae11fcde11dd0e11cd2e21bd5e21a' +
  'd8e219dae319dde318dfe318e2e418e5e419e7e419eae51aece51befe51cf1e51df4e61ef6e620f8e621fbe723fde725';

function lutFromHex(hex: string): ColorLut {
  const lut = new Uint8Array(hex.length / 2);
  for (let i = 0; i < lut.length; i++) lut[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return lut;
}

/** Viridis: perceptually uniform and colour-blind safe. */
export function buildViridisLut(): ColorLut {
  return lutFromHex(VIRIDIS_HEX);
}

/**
 * Where the height ramp starts on viridis. Its first entries are a dark purple
 * that is almost the colour of the dark basemap (contrast 1.3:1), so the
 * lowest points (the ground, which fills most of a view) were hard to see.
 * From here on, the ramp starts at a blue with a contrast of 2.5:1 against
 * the basemap.
 */
export const ELEVATION_RAMP_START = 0.25;

/** Linear interpolation in a table at `t` (0..1), one channel. */
function sample(lut: ColorLut, t: number, ch: number): number {
  const x = Math.max(0, Math.min(1, t)) * (lut.length / 3 - 1);
  const i = Math.floor(x);
  const j = Math.min(lut.length / 3 - 1, i + 1);
  return lut[i * 3 + ch]! + (lut[j * 3 + ch]! - lut[i * 3 + ch]!) * (x - i);
}

/** The height ramp: viridis from ELEVATION_RAMP_START to its end, 256 entries. The GPU shader uses the same mapping. */
export function buildElevationLut(): ColorLut {
  const v = buildViridisLut();
  const out = new Uint8Array(256 * 3);
  for (let k = 0; k < 256; k++) {
    const t = ELEVATION_RAMP_START + (1 - ELEVATION_RAMP_START) * (k / 255);
    for (let ch = 0; ch < 3; ch++) out[k * 3 + ch] = Math.round(sample(v, t, ch));
  }
  return out;
}

/**
 * Survey years: amber (older) to coral to orchid (newer). No colour of the
 * height ramp (viridis), so that an outline colour never reads as a height.
 */
const YEAR_STOPS: readonly (readonly [number, number, number])[] = [
  [240, 170, 60],
  [240, 110, 90],
  [215, 110, 230],
];

/** 256-entry table of the survey-year colours. */
export function buildYearLut(): ColorLut {
  const stops = Uint8Array.from(YEAR_STOPS.flat());
  const out = new Uint8Array(256 * 3);
  for (let k = 0; k < 256; k++) for (let ch = 0; ch < 3; ch++) out[k * 3 + ch] = Math.round(sample(stops, k / 255, ch));
  return out;
}

/** matplotlib `_magma_data` (CC0), 256 RGB entries rounded to 8 bits, as hex. */
const MAGMA_HEX =
  '00000401000501010601010802010902020b02020d03030f03031204041405041606051806051a07061c08071e090720' +
  '0a08220b09240c09260d0a290e0b2b100b2d110c2f120d31130d34140e36150e38160f3b180f3d19103f1a10421c1044' +
  '1d11471e114920114b21114e22115024125325125527125829115a2a115c2c115f2d11612f1163311165331067341069' +
  '36106b38106c390f6e3b0f703d0f713f0f72400f74420f75440f764510774710784910784a10794c117a4e117b4f127b' +
  '51127c52137c54137d56147d57157e59157e5a167e5c167f5d177f5f187f601880621980641a80651a80671b80681c81' +
  '6a1c816b1d816d1d816e1e81701f81721f817320817521817621817822817922827b23827c23827e2482802582812581' +
  '8326818426818627818827818928818b29818c29818e2a81902a81912b81932b80942c80962c80982d80992d809b2e7f' +
  '9c2e7f9e2f7fa02f7fa1307ea3307ea5317ea6317da8327daa337dab337cad347cae347bb0357bb2357bb3367ab5367a' +
  'b73779b83779ba3878bc3978bd3977bf3a77c03a76c23b75c43c75c53c74c73d73c83e73ca3e72cc3f71cd4071cf4070' +
  'd0416fd2426fd3436ed5446dd6456cd8456cd9466bdb476adc4869de4968df4a68e04c67e24d66e34e65e44f64e55064' +
  'e75263e85362e95462ea5661eb5760ec5860ed5a5fee5b5eef5d5ef05f5ef1605df2625df2645cf3655cf4675cf4695c' +
  'f56b5cf66c5cf66e5cf7705cf7725cf8745cf8765cf9785df9795df97b5dfa7d5efa7f5efa815ffb835ffb8560fb8761' +
  'fc8961fc8a62fc8c63fc8e64fc9065fd9266fd9467fd9668fd9869fd9a6afd9b6bfe9d6cfe9f6dfea16efea36ffea571' +
  'fea772fea973feaa74feac76feae77feb078feb27afeb47bfeb67cfeb77efeb97ffebb81febd82febf84fec185fec287' +
  'fec488fec68afec88cfeca8dfecc8ffecd90fecf92fed194fed395fed597fed799fed89afdda9cfddc9efddea0fde0a1' +
  'fde2a3fde3a5fde5a7fde7a9fde9aafdebacfcecaefceeb0fcf0b2fcf2b4fcf4b6fcf6b8fcf7b9fcf9bbfcfbbdfcfdbf';

/** Magma: perceptually uniform and colour-blind safe; differs from the viridis of the points. */
export function buildMagmaLut(): ColorLut {
  return lutFromHex(MAGMA_HEX);
}

/** CSS colour of entry `t` (0..1) of a table. */
export function lutCss(lut: ColorLut, t: number): string {
  const k = Math.round(Math.max(0, Math.min(1, t)) * 255) * 3;
  return `rgb(${lut[k]},${lut[k + 1]},${lut[k + 2]})`;
}

/** CSS linear gradient through a table, left to right. */
export function lutGradient(lut: ColorLut, stops = 9): string {
  return `linear-gradient(90deg,${Array.from({ length: stops }, (_, i) => lutCss(lut, i / (stops - 1))).join(',')})`;
}

/**
 * Maps the z component of interleaved xyz positions through `lut`.
 * Values outside [zMin, zMax] clamp to the ends of the table.
 */
export function colorByElevation(positions: Float32Array, zMin: number, zMax: number, lut: ColorLut): Uint8Array {
  const n = positions.length / 3;
  const out = new Uint8Array(n * 3);
  // 256 equal bins over [zMin, zMax]; zMax itself falls in the last bin.
  const scale = zMax > zMin ? 256 / (zMax - zMin) : 0;
  for (let i = 0; i < n; i++) {
    let k = ((positions[i * 3 + 2]! - zMin) * scale) | 0;
    k = k < 0 ? 0 : k > 255 ? 255 : k;
    out[i * 3] = lut[k * 3]!;
    out[i * 3 + 1] = lut[k * 3 + 1]!;
    out[i * 3 + 2] = lut[k * 3 + 2]!;
  }
  return out;
}
