import type { Bounds3, Hierarchy, NodeKey } from './types';

export const ROOT_KEY = '0-0-0-0';

export function parseKey(key: string): NodeKey {
  const parts = key.split('-');
  if (parts.length !== 4) throw new Error(`invalid EPT key ${key}`);
  const [d, x, y, z] = parts.map(Number) as [number, number, number, number];
  if (![d, x, y, z].every((n) => Number.isInteger(n) && n >= 0)) {
    throw new Error(`invalid EPT key ${key}`);
  }
  return { d, x, y, z };
}

export function keyToString(k: NodeKey): string {
  return `${k.d}-${k.x}-${k.y}-${k.z}`;
}

/** Bounds of a node: the root cube split 2^d times along each axis. */
export function nodeBounds(root: Bounds3, k: NodeKey): Bounds3 {
  const n = 2 ** k.d;
  const sx = (root[3] - root[0]) / n;
  const sy = (root[4] - root[1]) / n;
  const sz = (root[5] - root[2]) / n;
  return [
    root[0] + k.x * sx,
    root[1] + k.y * sy,
    root[2] + k.z * sz,
    root[0] + (k.x + 1) * sx,
    root[1] + (k.y + 1) * sy,
    root[2] + (k.z + 1) * sz,
  ];
}

/** Validates one ept-hierarchy JSON document. */
export function parseHierarchy(json: unknown): Hierarchy {
  if (typeof json !== 'object' || json === null || Array.isArray(json)) {
    throw new Error('hierarchy: root must be an object');
  }
  const out = new Map<string, number>();
  for (const [key, count] of Object.entries(json)) {
    if (typeof count !== 'number' || !Number.isInteger(count) || count < -1) {
      throw new Error(`hierarchy: invalid count for ${key}`);
    }
    parseKey(key);
    out.set(key, count);
  }
  return out;
}

/** Returns a new hierarchy that contains the entries of both inputs; entries of `b` win. */
export function mergeHierarchy(a: Hierarchy, b: Hierarchy): Hierarchy {
  const out = new Map(a);
  for (const [k, v] of b) out.set(k, v);
  return out;
}
