import { toVector } from './nsga3';
import type { ParetoPoint } from './selection';

/**
 * Hypervolume of a set of minimisation vectors against a reference point: the volume of space the
 * set dominates, bounded by the reference. Exact, by slicing on the last coordinate. Fronts here are
 * small, so the recursion is cheap.
 */
function nonDominated(points: number[][]): number[][] {
  return points.filter(
    (p, i) =>
      !points.some(
        (q, j) => j !== i && q.every((v, d) => v <= p[d]) && (q.some((v, d) => v < p[d]) || j < i),
      ),
  );
}

export function hypervolumeOf(points: readonly number[][], ref: readonly number[]): number {
  const inside = nonDominated(points.filter((p) => p.every((v, j) => v < ref[j])));
  if (inside.length === 0) return 0;
  const dim = ref.length;
  if (dim === 1) return ref[0] - Math.min(...inside.map((p) => p[0]));
  const last = dim - 1;
  const sorted = inside.slice().sort((a, b) => a[last] - b[last]);
  let volume = 0;
  for (let i = 0; i < sorted.length; i += 1) {
    const upper = i + 1 < sorted.length ? sorted[i + 1][last] : ref[last];
    const height = upper - sorted[i][last];
    if (height <= 0) continue;
    const slice = nonDominated(sorted.slice(0, i + 1).map((p) => p.slice(0, last)));
    volume += height * hypervolumeOf(slice, ref.slice(0, last));
  }
  return volume;
}

/**
 * Hypervolume of `front` relative to `reference` (normally the exact front). Both are scaled by the
 * reference's range and measured against a point 10% beyond its worst value on each objective, so
 * 1 means the front covers as much space as the reference. Above 1 cannot happen when the
 * reference is the true front.
 */
export function relativeHypervolume(front: readonly ParetoPoint[], reference: readonly ParetoPoint[]): number {
  if (reference.length === 0) return 1;
  const ref = reference.map((p) => toVector(p.objectives));
  const m = ref[0].length;
  const lo = Array.from({ length: m }, (_, j) => Math.min(...ref.map((v) => v[j])));
  const span = Array.from({ length: m }, (_, j) => Math.max(1e-9, Math.max(...ref.map((v) => v[j])) - lo[j]));
  const scale = (v: number[]) => v.map((x, j) => (x - lo[j]) / span[j]);
  const bound = new Array<number>(m).fill(1.1);
  const base = hypervolumeOf(ref.map(scale), bound);
  if (base <= 0) return 1;
  return hypervolumeOf(front.map((p) => scale(toVector(p.objectives))), bound) / base;
}

function ranks(values: readonly number[]): number[] {
  const order = values.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0]);
  const out = new Array<number>(values.length).fill(0);
  let i = 0;
  while (i < order.length) {
    let j = i;
    while (j + 1 < order.length && order[j + 1][0] === order[i][0]) j += 1;
    const mid = (i + j) / 2 + 1;
    for (let t = i; t <= j; t += 1) out[order[t][1]] = mid;
    i = j + 1;
  }
  return out;
}

/** Spearman rank correlation of two equal-length samples. Zero when either has no spread. */
export function spearman(x: readonly number[], y: readonly number[]): number {
  if (x.length !== y.length || x.length < 2) return 0;
  const a = ranks(x);
  const b = ranks(y);
  const ma = a.reduce((s, v) => s + v, 0) / a.length;
  const mb = b.reduce((s, v) => s + v, 0) / b.length;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < a.length; i += 1) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return da === 0 || db === 0 ? 0 : num / Math.sqrt(da * db);
}

export const OBJECTIVE_NAMES = ['travel', 'recovery', 'fulfilment', 'preservation'] as const;

/**
 * Pairwise Spearman correlation between the four objectives over a set of contact sets. A pair near
 * +/-1 would mean one objective is redundant; the evidence that all four are needed is that none is.
 * Recovery and fulfilment are reported as their natural (maximise) values.
 */
export function objectiveCorrelations(sets: readonly ParetoPoint[]): { a: string; b: string; rho: number }[] {
  const col = (key: (typeof OBJECTIVE_NAMES)[number]) => sets.map((p) => p.objectives[key]);
  const out: { a: string; b: string; rho: number }[] = [];
  for (let i = 0; i < OBJECTIVE_NAMES.length; i += 1) {
    for (let j = i + 1; j < OBJECTIVE_NAMES.length; j += 1) {
      out.push({ a: OBJECTIVE_NAMES[i], b: OBJECTIVE_NAMES[j], rho: spearman(col(OBJECTIVE_NAMES[i]), col(OBJECTIVE_NAMES[j])) });
    }
  }
  return out;
}
