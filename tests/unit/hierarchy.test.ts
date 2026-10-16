import { describe, expect, it } from 'vitest';
import { keyToString, mergeHierarchy, nodeBounds, parseHierarchy, parseKey } from '../../src/ept/hierarchy';
import { parseEptMetadata } from '../../src/ept/metadata';
import type { Bounds3 } from '../../src/ept/types';

describe('EPT keys', () => {
  it('parses and formats a key', () => {
    expect(parseKey('3-1-2-0')).toEqual({ d: 3, x: 1, y: 2, z: 0 });
    expect(keyToString(parseKey('3-1-2-0'))).toBe('3-1-2-0');
  });
  it('rejects malformed keys', () => {
    expect(() => parseKey('1-2-3')).toThrow();
    expect(() => parseKey('1-a-0-0')).toThrow();
    expect(() => parseKey('1--1-0-0')).toThrow();
  });
});

describe('nodeBounds', () => {
  const root: Bounds3 = [0, 0, 0, 8, 8, 8];
  it('returns the root cube at depth 0', () => {
    expect(nodeBounds(root, parseKey('0-0-0-0'))).toEqual(root);
  });
  it('splits the cube along each axis', () => {
    expect(nodeBounds(root, parseKey('1-1-0-1'))).toEqual([4, 0, 4, 8, 4, 8]);
    expect(nodeBounds(root, parseKey('3-7-7-7'))).toEqual([7, 7, 7, 8, 8, 8]);
  });
});

describe('parseHierarchy / mergeHierarchy', () => {
  const h = parseHierarchy({ '0-0-0-0': 10, '1-0-0-0': 5, '1-1-0-0': 0, '2-0-0-0': 3, '2-1-1-0': -1, '3-0-0-0': 2 });

  it('rejects invalid counts', () => {
    expect(() => parseHierarchy({ '0-0-0-0': 'x' })).toThrow();
    expect(() => parseHierarchy({ '0-0-0-0': -2 })).toThrow();
    expect(() => parseHierarchy([])).toThrow();
  });
  it('merges without changing the inputs', () => {
    const sub = parseHierarchy({ '2-1-1-0': 7, '3-2-2-0': 1 });
    const m = mergeHierarchy(h, sub);
    expect(m.get('2-1-1-0')).toBe(7);
    expect(h.get('2-1-1-0')).toBe(-1);
    expect(m.size).toBe(h.size + 1);
  });
});

describe('parseEptMetadata', () => {
  const doc = {
    bounds: [0, 0, 0, 1, 1, 1],
    boundsConforming: [0, 0, 0, 1, 1, 1],
    dataType: 'laszip',
    hierarchyType: 'json',
    points: 5,
    span: 256,
    schema: [{ name: 'X', size: 4, type: 'signed', scale: 0.01, offset: 0 }, { name: 'Red', size: 2, type: 'unsigned' }],
    srs: { authority: 'EPSG', horizontal: '3857' },
    version: '1.1.0',
  };
  it('reads the fields the viewer uses', () => {
    const m = parseEptMetadata(doc);
    expect(m.srsHorizontal).toBe('3857');
    expect(m.hasRgb).toBe(true);
    expect(m.span).toBe(256);
  });
  it('rejects unsupported documents', () => {
    expect(() => parseEptMetadata({ ...doc, hierarchyType: 'gzip' })).toThrow();
    expect(() => parseEptMetadata({ ...doc, bounds: [0, 0] })).toThrow();
  });
});
