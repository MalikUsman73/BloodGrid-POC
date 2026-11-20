/**
 * Evaluation of the document checks on synthetic prescriptions (no real patient data).
 *
 *   npm run evaluate:fraud
 *
 * What it measures:
 *  1. Field reading: printed prescription text is corrupted the way OCR corrupts it (look-alike
 *     characters, dropped characters, lost lines) at several noise levels, then run through the parser.
 *     Reports per-field accuracy, and how often an honest request is wrongly shown a mismatch.
 *  2. Mismatch detection: a request whose typed values differ from the document, to see how often it is caught.
 *  3. Duplicate hashes: synthetic page images, then a re-save at a different size, a brightness change,
 *     added noise, and an unrelated page. Reports look-alike recall and false-positive rate.
 *
 * Limit: real Tesseract could not be run here (its language data could not be downloaded in the
 * sandbox), so step 1 simulates OCR errors rather than measuring the engine. Treat its numbers as a test of
 * the parser's tolerance, and re-run with real scans when the team has consent-covered samples.
 */
import { writeFileSync } from 'node:fs';
import { HOSPITALS } from '../src/workflow/registry';
import { NEAR_DUPLICATE_BITS, compareFields, dHashFromRGBA, extractFields, hammingHex, type TypedFields } from '../src/fraud';

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const R = rng(2026);
const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(R() * xs.length)];
const int = (lo: number, hi: number) => lo + Math.floor(R() * (hi - lo + 1));

const FIRST = ['Ali', 'Sara', 'Bilal', 'Hina', 'Usman', 'Ayesha', 'Zain', 'Maryam', 'Hamza', 'Noor'];
const LAST = ['Raza', 'Khan', 'Malik', 'Ahmed', 'Sheikh', 'Butt', 'Iqbal', 'Hussain', 'Chaudhry', 'Siddiqui'];
const HOSP: Array<[string, string, string]> = HOSPITALS.map((h) => [h.id, h.name.toUpperCase(), h.id.replace('H-', '')]);
const GROUPS = ['O-', 'O+', 'A-', 'A+', 'B-', 'B+', 'AB-', 'AB+'];

interface Doc { typed: TypedFields; text: string }

function makeDoc(): Doc {
  const [hid, hname, code] = pick(HOSP);
  const patientName = `${pick(FIRST)} ${pick(LAST)}`;
  const doctorName = `Dr. ${pick(FIRST)} ${pick(LAST)}`;
  const mr = `${code}-${int(1000, 9999)}`;
  const pmdc = `${int(10000, 59999)}-${pick(['P', 'M', 'F'])}`;
  const group = pick(GROUPS);
  const units = int(1, 4);
  const d = new Date(Date.UTC(2026, 9, int(1, 19)));
  const iso = d.toISOString().slice(0, 10);
  const dmy = `${String(d.getUTCDate()).padStart(2, '0')}/10/2026`;
  const lines = [hname, 'Islamabad', `Patient: ${patientName}     Age: ${int(18, 80)}`, `MR No: ${mr}`, `Date: ${dmy}`, `Blood Group: ${group}`, `Units required: ${units}`, doctorName, `PMDC No: ${pmdc}`];
  const typed = { patientName, mrNumber: mr, doctorName, pmdcNumber: pmdc, hospitalId: hid, issuedOn: iso, bloodGroup: group, unitsPrescribed: units } as unknown as TypedFields;
  return { typed, text: lines.join('\n') };
}

const CONFUSE: Record<string, string> = { O: '0', '0': 'O', l: '1', '1': 'l', I: '1', S: '5', '5': 'S', B: '8', '8': 'B', e: 'c', a: 'o', n: 'm' };
function corrupt(text: string, rate: number): string {
  let out = '';
  for (const ch of text) {
    const r = R();
    if (ch === '\n') out += r < rate / 6 ? ' ' : ch; // a line break lost
    else if (r < rate / 3 && CONFUSE[ch]) out += CONFUSE[ch];
    else if (r < rate / 3 + rate / 6) continue; // dropped character
    else out += ch;
  }
  return out;
}

const KEYS = ['patientName', 'mrNumber', 'doctorName', 'pmdcNumber', 'hospitalId', 'issuedOn', 'bloodGroup', 'unitsPrescribed'] as const;
const N = 400;
const out: string[] = [];
const log = (s = '') => { out.push(s); console.log(s); };

log(`Synthetic prescription evaluation, ${N} documents per noise level, fixed seed 2026`);
log('');
log('1. Field reading under simulated OCR noise (share of fields read exactly right / read but wrong / not read)');
log('noise | ' + KEYS.map((k) => k.slice(0, 9).padEnd(9)).join(' | ') + ' | honest requests wrongly shown a mismatch');
for (const rate of [0, 0.02, 0.05, 0.1]) {
  const ok: Record<string, number> = {}; const wrong: Record<string, number> = {}; const none: Record<string, number> = {};
  KEYS.forEach((k) => { ok[k] = 0; wrong[k] = 0; none[k] = 0; });
  let falseMismatch = 0;
  for (let i = 0; i < N; i += 1) {
    const doc = makeDoc();
    const f = extractFields(corrupt(doc.text, rate)) as Record<string, unknown>;
    for (const k of KEYS) {
      const want = (doc.typed as unknown as Record<string, unknown>)[k];
      const got = f[k];
      if (got === undefined || got === null) none[k] += 1;
      else if (String(got).toLowerCase() === String(want).toLowerCase()) ok[k] += 1;
      else wrong[k] += 1;
    }
    const rows = compareFields(doc.typed, f as never);
    if (rows.some((r) => r.status === 'mismatch')) falseMismatch += 1;
  }
  const cell = (k: string) => `${Math.round((100 * ok[k]) / N)}/${Math.round((100 * wrong[k]) / N)}/${Math.round((100 * none[k]) / N)}`.padEnd(9);
  log(`${(rate * 100).toFixed(0).padStart(4)}% | ${KEYS.map(cell).join(' | ')} | ${((100 * falseMismatch) / N).toFixed(1)}%`);
}

log('');
log('2. Typed values that differ from the document (one field changed), clean read');
const caught: Record<string, number> = {};
for (const k of ['bloodGroup', 'unitsPrescribed', 'pmdcNumber', 'issuedOn']) {
  let c = 0;
  for (let i = 0; i < N; i += 1) {
    const doc = makeDoc();
    const f = extractFields(doc.text);
    const t = { ...doc.typed } as unknown as Record<string, unknown>;
    if (k === 'bloodGroup') t[k] = GROUPS[(GROUPS.indexOf(String(t[k])) + 1 + int(0, 6)) % 8];
    else if (k === 'unitsPrescribed') t[k] = Number(t[k]) + 1;
    else if (k === 'pmdcNumber') t[k] = `${int(60000, 99999)}-P`;
    else t[k] = '2026-09-01';
    if (compareFields(t as unknown as TypedFields, f).some((r) => r.status === 'mismatch')) c += 1;
  }
  caught[k] = c;
  log(`  ${k.padEnd(16)} caught ${((100 * c) / N).toFixed(1)}%`);
}

log('');
log(`3. Picture hashes (look-alike if within ${NEAR_DUPLICATE_BITS} bits of 64)`);
const W = 200; const H = 260;
function page(): Uint8ClampedArray {
  const px = new Uint8ClampedArray(W * H * 4).fill(255);
  const rect = (x0: number, y0: number, x1: number, y1: number, v: number) => {
    for (let y = Math.max(0, y0); y < Math.min(H, y1); y += 1) for (let x = Math.max(0, x0); x < Math.min(W, x1); x += 1) { const i = (y * W + x) * 4; px[i] = px[i + 1] = px[i + 2] = v; }
  };
  // Each page gets its own letterhead position and width, margins, line count and widths, stamp
  // position, and an uneven lighting gradient like a phone photo, so pages differ as real ones do.
  const lx = int(5, 60); const ly = int(4, 30);
  rect(lx, ly, lx + int(40, 130), ly + int(10, 26), int(20, 90));
  const top = int(40, 80); const gap = int(12, 20); const left = int(6, 40);
  for (let row = 0; row < int(6, 14); row += 1) rect(left, top + row * gap, left + int(30, 150), top + row * gap + int(5, 9), int(30, 120));
  const sx = int(10, 140); const sy = int(150, 220);
  rect(sx, sy, sx + int(30, 55), sy + int(20, 40), int(40, 130));
  const gx = (R() - 0.5) * 70; const gy = (R() - 0.5) * 70;
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) {
    const shade = (gx * x) / W + (gy * y) / H;
    const i = (y * W + x) * 4;
    for (let c = 0; c < 3; c += 1) px[i + c] = Math.max(0, Math.min(255, px[i + c] + shade));
  }
  return px;
}
function resample(src: Uint8ClampedArray, scale: number): { d: Uint8ClampedArray; w: number; h: number } {
  const w = Math.round(W * scale); const h = Math.round(H * scale);
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
    const s = (Math.min(H - 1, Math.floor(y / scale)) * W + Math.min(W - 1, Math.floor(x / scale))) * 4;
    d.set(src.subarray(s, s + 4), (y * w + x) * 4);
  }
  return { d, w, h };
}
const brighten = (src: Uint8ClampedArray, by: number) => src.map((v, i) => (i % 4 === 3 ? v : Math.min(255, v + by)));
const noisy = (src: Uint8ClampedArray, amp: number) => src.map((v, i) => (i % 4 === 3 ? v : Math.max(0, Math.min(255, v + (R() - 0.5) * amp))));
const hashOf = (p: Uint8ClampedArray, w = W, h = H) => dHashFromRGBA(p, w, h);

const M = 300;
const variants: Array<[string, (p: Uint8ClampedArray) => string]> = [
  ['re-saved at 60% size', (p) => { const r = resample(p, 0.6); return hashOf(r.d, r.w, r.h); }],
  ['brightness +30', (p) => hashOf(brighten(p, 30))],
  ['noise (amplitude 40)', (p) => hashOf(noisy(p, 40))],
  ['identical file', (p) => hashOf(p)],
];
for (const [name, fn] of variants) {
  let hit = 0;
  for (let i = 0; i < M; i += 1) {
    const p = page();
    if (hammingHex(hashOf(p), fn(p)) <= NEAR_DUPLICATE_BITS) hit += 1;
  }
  log(`  ${name.padEnd(22)} recall ${((100 * hit) / M).toFixed(1)}%`);
}
let fp = 0; const pairs = 3000;
for (let i = 0; i < pairs; i += 1) if (hammingHex(hashOf(page()), hashOf(page())) <= NEAR_DUPLICATE_BITS) fp += 1;
log(`  different pages        false positives ${((100 * fp) / pairs).toFixed(2)}% of ${pairs} pairs`);
log('');
log('   Threshold sweep (bits): mean recall over the three altered copies / false positives on different pages');
{
  const sets: number[][] = [[], [], []]; const diff: number[] = [];
  for (let i = 0; i < 400; i += 1) {
    const p = page(); const base = hashOf(p);
    const r = resample(p, 0.6);
    sets[0].push(hammingHex(base, hashOf(r.d, r.w, r.h)));
    sets[1].push(hammingHex(base, hashOf(brighten(p, 30))));
    sets[2].push(hammingHex(base, hashOf(noisy(p, 40))));
    diff.push(hammingHex(base, hashOf(page())));
  }
  for (const t of [2, 3, 4, 5, 6, 8, 10]) {
    const rec = sets.map((a) => a.filter((d) => d <= t).length / a.length).reduce((x, y) => x + y, 0) / 3;
    log(`   ${String(t).padStart(2)} bits: recall ${(100 * rec).toFixed(1)}% / false positives ${((100 * diff.filter((d) => d <= t).length) / diff.length).toFixed(2)}%`);
  }
}
log('');
log('Synthetic pages are rectangles of ink on paper, so they carry less detail than real photographs; the figures show how the hash behaves, not what real scans will do.');

writeFileSync('docs/fraud-evaluation-results.txt', out.join('\n') + '\n');
