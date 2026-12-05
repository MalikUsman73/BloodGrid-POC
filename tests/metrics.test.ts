import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CONFIG, buildContext, hypervolumeOf, igd, nsga2Front, nsga3Front, objectiveCorrelations, paretoFront,
  relativeHypervolume, spearman, dominates, type Donor,
} from '../src/engine';
import { donor, rng } from './fixtures';

function makePool(n: number, seed: number): Donor[] {
  const r = rng(seed);
  const groups = ['O+', 'O+', 'O-', 'A+', 'B+', 'O+'] as const;
  return Array.from({ length: n }, (_, i) =>
    donor({
      id: `m${String(i).padStart(3, '0')}`,
      group: groups[Math.floor(r() * groups.length)],
      distanceKm: 1 + r() * 13,
      daysSinceDonation: 90 + Math.floor(r() * 300),
      accepted: Math.floor(r() * 8),
      received: 8 + Math.floor(r() * 4),
    }),
  );
}

describe('hypervolume', () => {
  it('matches hand-computed volumes', () => {
    expect(hypervolumeOf([[1]], [3])).toBe(2);
    expect(hypervolumeOf([[1, 1]], [3, 3])).toBe(4);
    // Two incomparable points: 2x1 + 1x2 minus the 1x1 overlap = 3.
    expect(hypervolumeOf([[1, 2], [2, 1]], [3, 3])).toBe(3);
    expect(hypervolumeOf([[1, 1, 1]], [2, 3, 4])).toBe(6);
    expect(hypervolumeOf([[5, 5]], [3, 3])).toBe(0);
  });
  it('ignores dominated points', () => {
    expect(hypervolumeOf([[1, 1], [2, 2]], [3, 3])).toBe(4);
  });
});

describe('spearman', () => {
  it('is 1, -1 and 0 for monotone up, monotone down and constant', () => {
    expect(spearman([1, 2, 3, 4], [10, 20, 30, 45])).toBeCloseTo(1, 10);
    expect(spearman([1, 2, 3, 4], [9, 7, 3, 1])).toBeCloseTo(-1, 10);
    expect(spearman([1, 2, 3], [5, 5, 5])).toBe(0);
  });
});

describe('NSGA-II comparator and front quality', () => {
  const pool = makePool(18, 11);
  const ctx = buildContext(pool, 'O+', DEFAULT_CONFIG);

  it('returns valid, non-dominated sets of size k and is reproducible', () => {
    const a = nsga2Front(pool, 3, ctx, 'Urgent', { seed: 4 });
    const b = nsga2Front(pool, 3, ctx, 'Urgent', { seed: 4 });
    expect(a.front).toEqual(b.front);
    for (const p of a.front) {
      expect(new Set(p.donorIds).size).toBe(3);
      for (const q of a.front) expect(dominates(p.objectives, q.objectives)).toBe(false);
    }
  });

  it('both algorithms reach (nearly) the full hypervolume of the exact front', () => {
    for (const [k, seed] of [[3, 1], [4, 2]] as const) {
      const oracle = paretoFront(pool, k, ctx, 'Urgent');
      const n3 = nsga3Front(pool, k, ctx, 'Urgent', { seed });
      const n2 = nsga2Front(pool, k, ctx, 'Urgent', { seed });
      expect(relativeHypervolume(oracle.front, oracle.front)).toBeCloseTo(1, 10);
      expect(relativeHypervolume(n3.front, oracle.front)).toBeGreaterThan(0.95);
      expect(relativeHypervolume(n2.front, oracle.front)).toBeGreaterThan(0.95);
      expect(relativeHypervolume(n3.front, oracle.front)).toBeLessThanOrEqual(1 + 1e-9);
      expect(igd(n2.front, oracle.front)).toBeLessThan(0.15);
    }
  });

  it('shows no pair of objectives is redundant across the exact front', () => {
    const oracle = paretoFront(pool, 3, ctx, 'Urgent');
    const pairs = objectiveCorrelations(oracle.front);
    expect(pairs).toHaveLength(6);
    for (const p of pairs) expect(Math.abs(p.rho)).toBeLessThan(0.95);
  });
});
