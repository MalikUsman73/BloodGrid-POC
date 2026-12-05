/**
 * Compares NSGA-III with the NSGA-II comparator against the exact Pareto front, and reports how the
 * four objectives correlate. Run with: npm run benchmark
 */
import {
  DEFAULT_CONFIG, buildContext, dominates, igd, nsga2Front, nsga3Front, objectiveCorrelations, paretoFront,
  relativeHypervolume, type BloodGroup, type Donor,
} from '../src/engine';
import { seededRandom } from '../src/engine';

function makePool(n: number, seed: number): Donor[] {
  const r = seededRandom(seed);
  const groups: BloodGroup[] = ['O+', 'O+', 'O-', 'A+', 'B+', 'O+'];
  return Array.from({ length: n }, (_, i) => ({
    id: `b${String(i).padStart(3, '0')}`,
    code: `D-${i}`,
    group: groups[Math.floor(r() * groups.length)],
    sector: 'G-9',
    distanceKm: 1 + r() * 13,
    daysSinceDonation: 90 + Math.floor(r() * 300),
    available: true,
    heldBy: null,
    contactsLast30d: 0,
    accepted: Math.floor(r() * 8),
    received: 8 + Math.floor(r() * 4),
  }));
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const rows: string[] = [];
rows.push('| Pool | k | Exact sets | NSGA-III HV | NSGA-II HV | NSGA-III IGD | NSGA-II IGD | NSGA-III evals | NSGA-II evals | Exact evals |');
rows.push('|---|---|---|---|---|---|---|---|---|---|');
const allFront = [] as ReturnType<typeof paretoFront>['front'];

for (const [n, k] of [[16, 3], [18, 3], [18, 4], [22, 4]] as const) {
  const acc = { h3: [] as number[], h2: [] as number[], i3: [] as number[], i2: [] as number[], e3: [] as number[], e2: [] as number[], ex: [] as number[], fr: [] as number[] };
  for (let s = 1; s <= 10; s += 1) {
    const pool = makePool(n, 100 * n + s);
    const ctx = buildContext(pool, 'O+', DEFAULT_CONFIG);
    const exact = paretoFront(pool, k, ctx, 'Urgent');
    allFront.push(...exact.front);
    const a = nsga3Front(pool, k, ctx, 'Urgent', { seed: s });
    const b = nsga2Front(pool, k, ctx, 'Urgent', { seed: s });
    acc.h3.push(relativeHypervolume(a.front, exact.front));
    acc.h2.push(relativeHypervolume(b.front, exact.front));
    acc.i3.push(igd(a.front, exact.front));
    acc.i2.push(igd(b.front, exact.front));
    acc.e3.push(a.evaluated);
    acc.e2.push(b.evaluated);
    acc.ex.push(exact.evaluated);
    acc.fr.push(exact.front.length);
  }
  const f = (x: number[], d = 3) => mean(x).toFixed(d);
  rows.push(`| ${n} | ${k} | ${f(acc.fr, 1)} | ${f(acc.h3)} | ${f(acc.h2)} | ${f(acc.i3)} | ${f(acc.i2)} | ${f(acc.e3, 0)} | ${f(acc.e2, 0)} | ${f(acc.ex, 0)} |`);
}

// Larger pools, where exhaustive search is not an option: a tight evaluation budget, with the
// non-dominated union of long runs of both algorithms standing in for the true front.
const big = ['| Pool | k | Budget (evals) | NSGA-III HV | NSGA-II HV | NSGA-III IGD | NSGA-II IGD |', '|---|---|---|---|---|---|---|'];
for (const [n, k, budget] of [[36, 5, 1200], [48, 5, 1800]] as const) {
  const hv3: number[] = [], hv2: number[] = [], g3: number[] = [], g2: number[] = [];
  for (let s = 1; s <= 8; s += 1) {
    const pool = makePool(n, 7000 + 10 * n + s);
    const ctx = buildContext(pool, 'O+', DEFAULT_CONFIG);
    const long = [1, 2].flatMap((sd) => [
      ...nsga3Front(pool, k, ctx, 'Urgent', { seed: 50 + sd, maxEvaluations: 12_000, patience: 40 }).front,
      ...nsga2Front(pool, k, ctx, 'Urgent', { seed: 50 + sd, maxEvaluations: 12_000, patience: 40 }).front,
    ]);
    const ref = long.filter((p) => !long.some((q) => q !== p && dominates(q.objectives, p.objectives)));
    const a = nsga3Front(pool, k, ctx, 'Urgent', { seed: s, maxEvaluations: budget, patience: 1000 });
    const b = nsga2Front(pool, k, ctx, 'Urgent', { seed: s, maxEvaluations: budget, patience: 1000 });
    hv3.push(relativeHypervolume(a.front, ref)); hv2.push(relativeHypervolume(b.front, ref));
    g3.push(igd(a.front, ref)); g2.push(igd(b.front, ref));
  }
  big.push(`| ${n} | ${k} | ${budget} | ${mean(hv3).toFixed(3)} | ${mean(hv2).toFixed(3)} | ${mean(g3).toFixed(3)} | ${mean(g2).toFixed(3)} |`);
}

console.log('Mean over 10 seeded pools per row. HV is relative to the exact front (1.000 = full coverage); IGD lower is better.\n');
console.log(rows.join('\n'));
console.log('\nLarger pools, tight budget, reference = non-dominated union of long runs (8 pools per row):\n');
console.log(big.join('\n'));
console.log('\nSpearman correlation between objectives over every exact-front set above:\n');
for (const p of objectiveCorrelations(allFront)) console.log(`  ${p.a} vs ${p.b}: ${p.rho.toFixed(3)}`);
