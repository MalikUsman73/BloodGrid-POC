import { describe, expect, it } from 'vitest';
import {
  HASH_COLS, HASH_ROWS, NEAR_DUPLICATE_BITS, compareFields, dHashFromRGBA, extractFields, hammingHex, isPHash, parseBloodGroup, parseDate,
  parseHospital, parsePmdc, parseUnits, sameName, type TypedFields,
} from '../src/fraud';
import { rng } from './fixtures';

/** A grey test picture: a gradient with some blocks, so there is structure to hash. */
function picture(w: number, h: number, seed: number, opts: { noise?: number; brighten?: number; shift?: number } = {}) {
  const r = rng(seed);
  const blocks = Array.from({ length: 14 }, () => ({ x: Math.floor(r() * w), y: Math.floor(r() * h), w: 8 + Math.floor(r() * (w / 4)), h: 4 + Math.floor(r() * (h / 4)), v: Math.floor(r() * 255) }));
  const noise = rng(seed + 99);
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      let v = 255 - ((x + (opts.shift ?? 0)) / w) * 90;
      for (const b of blocks) if (x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h) v = b.v;
      v = v + (opts.brighten ?? 0) + (opts.noise ? (noise() - 0.5) * opts.noise : 0);
      const i = (y * w + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = Math.max(0, Math.min(255, v));
      data[i + 3] = 255;
    }
  }
  return { data, w, h };
}

describe('perceptual hash', () => {
  it('gives 16 hex digits, the same for the same picture', () => {
    const p = picture(180, 240, 1);
    const a = dHashFromRGBA(p.data, p.w, p.h);
    expect(isPHash(a)).toBe(true);
    expect(dHashFromRGBA(p.data, p.w, p.h)).toBe(a);
    expect(HASH_COLS * HASH_ROWS).toBe(72);
  });

  it('keeps a re-save close: noise, a brighter copy and a different resolution stay within the near-duplicate distance', () => {
    const base = picture(180, 240, 7);
    const hash = dHashFromRGBA(base.data, base.w, base.h);
    const noisy = picture(180, 240, 7, { noise: 8 });
    const bright = picture(180, 240, 7, { brighten: 18 });
    // The same page photographed at a different size.
    const small = picture(180, 240, 7);
    const down = new Uint8ClampedArray(90 * 120 * 4);
    for (let y = 0; y < 120; y += 1) for (let x = 0; x < 90; x += 1) for (let c = 0; c < 4; c += 1) down[(y * 90 + x) * 4 + c] = small.data[((y * 2) * 180 + x * 2) * 4 + c];
    // Re-saves move a few bits; unrelated pages move 20-30. The look-alike line itself (NEAR_DUPLICATE_BITS)
    // is set from scripts/evaluate-fraud.ts, trading a little recall for fewer false rejections.
    for (const d of [dHashFromRGBA(noisy.data, noisy.w, noisy.h), dHashFromRGBA(bright.data, bright.w, bright.h), dHashFromRGBA(down, 90, 120)]) {
      expect(hammingHex(hash, d)).toBeLessThanOrEqual(8);
    }
  });

  it('keeps unrelated pages far apart', () => {
    const a = picture(180, 240, 1);
    const ha = dHashFromRGBA(a.data, a.w, a.h);
    let far = 0;
    for (let seed = 2; seed <= 21; seed += 1) {
      const b = picture(180, 240, seed);
      if (hammingHex(ha, dHashFromRGBA(b.data, b.w, b.h)) > NEAR_DUPLICATE_BITS) far += 1;
    }
    expect(far).toBe(20);
  });

  it('counts differing bits', () => {
    expect(hammingHex('0000000000000000', 'ffffffffffffffff')).toBe(64);
    expect(hammingHex('f0f0f0f0f0f0f0f0', 'f0f0f0f0f0f0f0f3')).toBe(2);
    expect(hammingHex('ab', 'abc')).toBe(Infinity);
  });

  it('rejects data that does not match the stated size', () => {
    expect(() => dHashFromRGBA(new Uint8ClampedArray(10), 10, 10)).toThrow();
  });
});

describe('reading a prescription', () => {
  const TEXT = `CAPITAL GENERAL HOSPITAL
Islamabad
Patient: Ali Raza     Age: 46
MR No: CGH-1001
Date: 18/10/2026
Blood Group: A+
Units required: 2
Dr. Sana Malik
PMDC No: 10234-P`;

  it('drops stray marks that OCR reads between the name and the age', () => {
    expect(extractFields('Patient: Hina Iqbal ~~ Age: 57\nMR No: EMC-2996').patientName).toBe('Hina Iqbal');
    expect(extractFields('Patient: Sara Khan | Age: 78').patientName).toBe('Sara Khan');
  });

  it('pulls named fields out of typical printed text', () => {
    expect(extractFields(TEXT)).toEqual({
      patientName: 'Ali Raza', mrNumber: 'CGH-1001', doctorName: 'Dr. Sana Malik', pmdcNumber: '10234-P',
      hospitalId: 'H-CGH', issuedOn: '2026-10-18', bloodGroup: 'A+', unitsPrescribed: 2,
    });
  });

  it('reads a form laid out as a table, where labels and values have no colon between them', () => {
    const table = 'WEST MEDICAL CENTRE — BLOOD REQUISITION FORM\nPatient name Fatima Noor\nMR number WMC-8102\nDate 04/12/2026\nBlood group O+\nUnits required 1\nConsultant Dr. Kamran Shah\nPMDC registration 15562-B';
    expect(extractFields(table)).toEqual({
      patientName: 'Fatima Noor', mrNumber: 'WMC-8102', doctorName: 'Dr. Kamran Shah', pmdcNumber: '15562-B',
      hospitalId: 'H-WMC', issuedOn: '2026-12-04', bloodGroup: 'O+', unitsPrescribed: 1,
    });
  });

  it('reads dates in the forms prescriptions use, and refuses impossible ones', () => {
    expect(parseDate('Date: 05-11-2026')).toBe('2026-11-05');
    expect(parseDate('Dated 2026-11-05')).toBe('2026-11-05');
    expect(parseDate('Date: 5 Nov 2026')).toBe('2026-11-05');
    expect(parseDate('Date: 31/02/2026')).toBeUndefined();
    expect(parseDate('no date here')).toBeUndefined();
  });

  it('reads blood groups only where the document says blood group, never from stray letters', () => {
    expect(parseBloodGroup('Blood Group: O Negative')).toBe('O-');
    expect(parseBloodGroup('Blood type: ab+')).toBe('AB+');
    expect(parseBloodGroup('Take A+ vitamin daily')).toBeUndefined();
  });

  it('repairs digits OCR confuses with letters in a PMDC number, and takes the number even without the label', () => {
    expect(parsePmdc('PMDC No: 1O234-P')).toBe('10234-P');
    expect(parsePmdc('Reg. No. 52309-P')).toBe('52309-P');
    expect(parsePmdc('stamp 31455-F here')).toBe('31455-F');
    expect(parsePmdc('nothing')).toBeUndefined();
  });

  it('reads units and the hospital name, and leaves fields it cannot find out', () => {
    expect(parseUnits('Units: 3')).toBe(3);
    expect(parseUnits('please arrange 2 bags')).toBe(2);
    expect(parseUnits('no quantity')).toBeUndefined();
    expect(parseHospital('Federal Medical Complex, G-6')).toBe('H-FMC');
    expect(parseHospital('Some clinic')).toBeUndefined();
    expect(extractFields('nothing useful')).toEqual({});
  });
});

describe('comparing typed and read fields', () => {
  const typed: TypedFields = {
    patientName: 'Ali Raza', mrNumber: 'CGH-1001', doctorName: 'Dr. Sana Malik', pmdcNumber: '10234-P', hospitalId: 'H-CGH',
    issuedOn: '2026-10-18', bloodGroup: 'A+', unitsPrescribed: 2,
  };
  const status = (rows: ReturnType<typeof compareFields>, f: string) => rows.find((r) => r.field === f)?.status;

  it('matches, mismatches and leaves unread fields unjudged', () => {
    const rows = compareFields(typed, { bloodGroup: 'B+', unitsPrescribed: 2, pmdcNumber: '10234-P' });
    expect(status(rows, 'bloodGroup')).toBe('mismatch');
    expect(status(rows, 'unitsPrescribed')).toBe('match');
    expect(status(rows, 'pmdcNumber')).toBe('match');
    expect(status(rows, 'issuedOn')).toBe('unread');
    expect(status(rows, 'doctorName')).toBe('unread');
  });

  it('forgives small OCR slips in names but not different people', () => {
    expect(sameName('Dr. Sana Malik', 'Sana Malick')).toBe(true);
    expect(sameName('Ali Raza', 'Raza Ali')).toBe(true);
    expect(sameName('Ali Raza', 'Bilal Ahmed')).toBe(false);
    expect(sameName('', 'Ali')).toBe(false);
  });

  it('ignores punctuation and case in identifiers', () => {
    const rows = compareFields(typed, { mrNumber: 'cgh 1001', pmdcNumber: '10234 p' });
    expect(status(rows, 'mrNumber')).toBe('match');
    expect(status(rows, 'pmdcNumber')).toBe('match');
  });
});

describe('server copy of the hash', () => {
  it('is byte-identical to the browser version, so both compute the same value', async () => {
    const { readFileSync } = await import('node:fs');
    expect(readFileSync('supabase/functions/_shared/phash.ts', 'utf8')).toBe(readFileSync('src/fraud/phash.ts', 'utf8'));
  });
});
