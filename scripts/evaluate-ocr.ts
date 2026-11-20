/**
 * Measures the real OCR engine (Tesseract.js, the one the browser uses) on synthetic prescription images.
 *
 *   OCR_LANG_PATH=<folder holding eng.traineddata.gz> npm run evaluate:ocr
 *
 * Each synthetic prescription is drawn as a page in headless Chromium and photographed under three
 * conditions (clean scan, a phone-like photo that is smaller, slightly blurred and tilted, and a poor photo),
 * then read by Tesseract and passed through the same parser and comparison the app uses. Reports per-field
 * accuracy, how often an honest request would wrongly show a mismatch, and the engine's confidence.
 *
 * The language data comes from the npm package `@tesseract.js-data/eng`; set OCR_LANG_PATH to its
 * `4.0.0_best_int` folder (the browser build downloads the same file from a CDN). Pages use a clean sans-serif
 * font, so results are an upper bound for printed prescriptions and say nothing about handwriting.
 */
import { writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { createWorker } from 'tesseract.js';
import { compareFields, extractFields } from '../src/fraud';
import { docMaker, rng, type Doc } from './synthetic-docs';

const LANG = process.env.OCR_LANG_PATH;
if (!LANG) {
  console.error('Set OCR_LANG_PATH to the folder that holds eng.traineddata.gz.');
  process.exit(1);
}
const PER_CONDITION = Number(process.env.OCR_DOCS ?? 30);
const { makeDoc } = docMaker(rng(2026));

const CONDITIONS = [
  { name: 'clean scan', width: 900, css: '' },
  { name: 'phone photo', width: 520, css: 'filter: blur(0.7px) contrast(0.9); transform: rotate(1.5deg);' },
  { name: 'poor photo', width: 360, css: 'filter: blur(1.3px) contrast(0.75) brightness(0.92); transform: rotate(-3deg);' },
] as const;

function html(doc: Doc, css: string, width: number): string {
  const lines = doc.text.split('\n').map((l, i) => `<div style="${i === 0 ? 'font-size:26px;font-weight:700;margin-bottom:6px' : 'font-size:20px;margin:8px 0'}">${l.replace(/ {2,}/g, (m) => '&nbsp;'.repeat(m.length))}</div>`).join('');
  return `<body style="margin:0;background:#fff"><div style="width:${width}px;padding:${Math.round(width * 0.06)}px;box-sizing:border-box;font-family:Arial,Helvetica,sans-serif;color:#222;${css}">${lines}</div></body>`;
}

const KEYS = ['patientName', 'mrNumber', 'doctorName', 'pmdcNumber', 'hospitalId', 'issuedOn', 'bloodGroup', 'unitsPrescribed'] as const;
const out: string[] = [];
const log = (s = '') => { out.push(s); console.log(s); };

const browser = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
const page = await browser.newPage({ deviceScaleFactor: 1 });
const worker = await createWorker('eng', 1, { langPath: LANG, cacheMethod: 'none' });

log(`Real Tesseract.js on synthetic prescription images, ${PER_CONDITION} documents per condition, fixed seed 2026`);
log('');
log('condition    | ' + KEYS.map((k) => k.slice(0, 9).padEnd(9)).join(' | ') + ' | honest mismatch | mean confidence');
log('(each field: % read exactly right / read but wrong / not read)');
for (const c of CONDITIONS) {
  const ok: Record<string, number> = {}; const wrong: Record<string, number> = {}; const none: Record<string, number> = {};
  KEYS.forEach((k) => { ok[k] = 0; wrong[k] = 0; none[k] = 0; });
  let mismatch = 0; let conf = 0;
  for (let i = 0; i < PER_CONDITION; i += 1) {
    const doc = makeDoc();
    await page.setViewportSize({ width: c.width + 40, height: 700 });
    await page.setContent(html(doc, c.css, c.width));
    const png = await page.screenshot({ fullPage: true });
    const { data } = await worker.recognize(png);
    conf += data.confidence;
    const f = extractFields(data.text) as Record<string, unknown>;
    for (const k of KEYS) {
      const want = (doc.typed as unknown as Record<string, unknown>)[k];
      const got = f[k];
      if (got === undefined || got === null) none[k] += 1;
      else if (String(got).toLowerCase() === String(want).toLowerCase()) ok[k] += 1;
      else wrong[k] += 1;
    }
    if (compareFields(doc.typed, f as never).some((r) => r.status === 'mismatch')) mismatch += 1;
  }
  const n = PER_CONDITION;
  const cell = (k: string) => `${Math.round((100 * ok[k]) / n)}/${Math.round((100 * wrong[k]) / n)}/${Math.round((100 * none[k]) / n)}`.padEnd(9);
  log(`${c.name.padEnd(12)} | ${KEYS.map(cell).join(' | ')} | ${((100 * mismatch) / n).toFixed(0).padStart(5)}%           | ${(conf / n).toFixed(0)}`);
}
await worker.terminate();
await browser.close();
log('');
log('Printed Arial-style text on a white page; handwriting, stamps and coloured paper are not covered.');
writeFileSync('docs/ocr-evaluation-results.txt', out.join('\n') + '\n');
