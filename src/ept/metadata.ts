import type { Bounds3, EptMetadata, EptSchemaEntry } from './types';

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function toBounds3(v: unknown, field: string): Bounds3 {
  if (!Array.isArray(v) || v.length !== 6 || !v.every((n) => typeof n === 'number')) {
    throw new Error(`ept.json: ${field} must be an array of 6 numbers`);
  }
  const [a, b, c, d, e, f] = v as number[];
  return [a!, b!, c!, d!, e!, f!];
}

function toSchema(v: unknown): EptSchemaEntry[] {
  if (!Array.isArray(v)) throw new Error('ept.json: schema must be an array');
  return v.map((s, i) => {
    if (!isRecord(s) || typeof s.name !== 'string' || typeof s.size !== 'number') {
      throw new Error(`ept.json: schema[${i}] is malformed`);
    }
    const type = s.type;
    if (type !== 'signed' && type !== 'unsigned' && type !== 'float') {
      throw new Error(`ept.json: schema[${i}].type is invalid`);
    }
    return {
      name: s.name,
      size: s.size,
      type,
      ...(typeof s.scale === 'number' ? { scale: s.scale } : {}),
      ...(typeof s.offset === 'number' ? { offset: s.offset } : {}),
    };
  });
}

/** Validates a parsed ept.json document and returns the fields this viewer uses. */
export function parseEptMetadata(json: unknown): EptMetadata {
  if (!isRecord(json)) throw new Error('ept.json: root must be an object');
  const dataType = json.dataType;
  if (dataType !== 'laszip' && dataType !== 'binary' && dataType !== 'zstandard') {
    throw new Error(`ept.json: unsupported dataType ${String(dataType)}`);
  }
  if (json.hierarchyType !== 'json') {
    throw new Error(`ept.json: unsupported hierarchyType ${String(json.hierarchyType)}`);
  }
  if (typeof json.points !== 'number' || typeof json.span !== 'number') {
    throw new Error('ept.json: points and span must be numbers');
  }
  const bounds = toBounds3(json.bounds, 'bounds');
  const schema = toSchema(json.schema);
  const srs = isRecord(json.srs) ? json.srs : {};
  return {
    bounds,
    boundsConforming: json.boundsConforming === undefined ? bounds : toBounds3(json.boundsConforming, 'boundsConforming'),
    dataType,
    hierarchyType: 'json',
    points: json.points,
    span: json.span,
    schema,
    srsHorizontal: typeof srs.horizontal === 'string' ? srs.horizontal : null,
    hasRgb: schema.some((s) => s.name === 'Red'),
  };
}
