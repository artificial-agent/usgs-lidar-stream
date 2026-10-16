import { describe, expect, it } from 'vitest';
import { planEviction, planRequests } from '../../src/cache/plan';

const e = (key: string, points: number, lastUsed: number) => ({ key, points, lastUsed });

describe('planEviction', () => {
  it('evicts nothing under budget', () => {
    expect(planEviction([e('a', 5, 1), e('b', 5, 2)], new Set(), 10)).toEqual([]);
  });
  it('evicts off-screen nodes first, least recently used first', () => {
    const entries = [e('onOld', 4, 1), e('offNew', 4, 9), e('offOld', 4, 2), e('onNew', 4, 10)];
    expect(planEviction(entries, new Set(['onOld', 'onNew']), 12)).toEqual(['offOld']);
    expect(planEviction(entries, new Set(['onOld', 'onNew']), 8)).toEqual(['offOld', 'offNew']);
  });
  it('evicts desired nodes only when off-screen nodes are not enough', () => {
    const entries = [e('onOld', 4, 1), e('off', 4, 9), e('onNew', 4, 10)];
    expect(planEviction(entries, new Set(['onOld', 'onNew']), 4)).toEqual(['off', 'onOld']);
  });
  it('does not change its input', () => {
    const entries = [e('b', 4, 2), e('a', 4, 1)];
    planEviction(entries, new Set(), 0);
    expect(entries.map((x) => x.key)).toEqual(['b', 'a']);
  });
});

describe('planRequests', () => {
  it('starts the most urgent missing nodes up to the concurrency cap', () => {
    const p = planRequests(['a', 'b', 'c', 'd'], new Set(['a']), new Set(), 2);
    expect(p).toEqual({ start: ['b', 'c'], cancel: [] });
  });
  it('cancels in-flight nodes that left the view and reuses their slots', () => {
    const p = planRequests(['a', 'b', 'c'], new Set(), new Set(['x', 'a']), 2);
    expect(p.cancel).toEqual(['x']);
    expect(p.start).toEqual(['b']);
  });
  it('does not start a node twice', () => {
    expect(planRequests(['a'], new Set(), new Set(['a']), 4).start).toEqual([]);
  });
});
