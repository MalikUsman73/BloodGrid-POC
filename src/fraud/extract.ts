import { BLOOD_GROUPS, type BloodGroup } from '../engine';
import { HOSPITALS } from '../workflow/registry';

/**
 * Turns the text OCR read from a prescription into named fields. It never guesses a value it cannot
 * find: a field that is not there is left out, and the caller treats "not read" as a reason to ask
 * the seeker, never as evidence of fraud.
 */
export interface ExtractedFields {
  patientName?: string;
  mrNumber?: string;
  doctorName?: string;
  pmdcNumber?: string;
  hospitalId?: string;
  issuedOn?: string;
  bloodGroup?: BloodGroup;
  unitsPrescribed?: number;
}

export type ExtractedKey = keyof ExtractedFields;
export const EXTRACTED_KEYS: ExtractedKey[] = [
  'patientName', 'mrNumber', 'doctorName', 'pmdcNumber', 'hospitalId', 'issuedOn', 'bloodGroup', 'unitsPrescribed',
];

export interface OcrResult {
  text: string;
  /** Mean word confidence from the engine, 0 to 100. */
  confidence: number;
  engine: string;
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

const pad = (n: number) => String(n).padStart(2, '0');

function isoDate(y: number, m: number, d: number): string | undefined {
  if (y < 100) y += 2000;
  if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return undefined;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return undefined;
  return `${y}-${pad(m)}-${pad(d)}`;
}

/** Digits that OCR commonly confuses with letters, repaired inside a numeric token. */
const digits = (s: string) => s.replace(/[Oo]/g, '0').replace(/[Il|]/g, '1').replace(/S/g, '5').replace(/B/g, '8');

export function parseDate(text: string): string | undefined {
  const label = /(?:date|dated|issued(?:\s+on)?)\s*[:.-]?\s*([^\n]{6,24})/i.exec(text);
  const scopes = label ? [label[1], text] : [text];
  for (const scope of scopes) {
    let m = /\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/.exec(scope);
    if (m) {
      const d = isoDate(+m[1], +m[2], +m[3]);
      if (d) return d;
    }
    m = /\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})\b/.exec(scope);
    if (m) {
      const d = isoDate(+m[3], +m[2], +m[1]);
      if (d) return d;
    }
    m = /\b(\d{1,2})\s+([A-Za-z]{3,9})\.?,?\s+(\d{2,4})\b/.exec(scope);
    if (m) {
      const mon = MONTHS[m[2].slice(0, 4).toLowerCase()] ?? MONTHS[m[2].slice(0, 3).toLowerCase()];
      if (mon) {
        const d = isoDate(+m[3], mon, +m[1]);
        if (d) return d;
      }
    }
  }
  return undefined;
}

export function parseBloodGroup(text: string): BloodGroup | undefined {
  const find = (scope: string): BloodGroup | undefined => {
    const m = /\b(AB|A|B|O)\s*(\+|-|–|−|pos(?:itive)?|neg(?:ative)?)(?![A-Za-z])/i.exec(scope);
    if (!m) return undefined;
    const sign = /^(\+|pos)/i.test(m[2]) ? '+' : '-';
    const g = `${m[1].toUpperCase()}${sign}`;
    return (BLOOD_GROUPS as readonly string[]).includes(g) ? (g as BloodGroup) : undefined;
  };
  // Every "blood ..." label is tried: a form titled "Blood requisition form" must not hide the "Blood group" line.
  for (const label of text.matchAll(/blood\s*(?:group|type)?\s*[:.|-]?\s*([^\n]{0,24})/gi)) {
    const g = find(label[1]);
    if (g) return g;
  }
  return undefined;
}

export function parsePmdc(text: string): string | undefined {
  const m = /(?:PMDC|PM&DC|reg(?:istration)?\.?\s*(?:no\.?|number|#))\s*(?:no\.?|number|#)?\s*[:.-]?\s*([0-9OIlS]{4,6})\s*[-–]\s*([A-Z])\b/i.exec(text);
  if (m) return `${digits(m[1])}-${m[2].toUpperCase()}`;
  const loose = /\b(\d{4,6})\s*-\s*([A-Z])\b/.exec(text);
  return loose ? `${loose[1]}-${loose[2]}` : undefined;
}

export function parseUnits(text: string): number | undefined {
  const label = /(?:units?|bags?|pints?)\s*(?:required|needed|prescribed|of blood)?\s*[:.|-]?\s*(\d{1,2})\b/i.exec(text);
  if (label) return +label[1];
  const m = /\b(\d{1,2})\s*(?:units?|bags?|pints?)\b/i.exec(text);
  return m ? +m[1] : undefined;
}

export function parseDoctor(text: string): string | undefined {
  const m = /\b(Dr\.?[ \t]+[A-Z][A-Za-z'.-]+(?:[ \t]+[A-Z][A-Za-z'.-]+){0,3})/.exec(text);
  return m ? m[1].replace(/\s+/g, ' ').trim() : undefined;
}

function after(text: string, labels: string): string | undefined {
  // The separator is optional: forms laid out as tables read as "Patient name Fatima Noor" with no colon.
  const m = new RegExp(`(?:${labels})\\s*[:.|-]?\\s*([^\\n]{2,60})`, 'i').exec(text);
  return m ? m[1].trim() : undefined;
}

export function parsePatient(text: string): string | undefined {
  const v = after(text, 'name\\s*of\\s*patient|patient(?:\\s*name)?');
  // OCR often reads the gap before "Age" as stray marks (~~, |), so trailing non-letters are dropped too.
  return v?.replace(/\b(?:age|sex|mr|mrn|reg|gender|date)\b.*$/i, '').replace(/[^A-Za-z.'’)]+$/, '').trim() || undefined;
}

export function parseMr(text: string): string | undefined {
  const m = /(?:MR\s*(?:No\.?|Number|#)?|MRN|Record\s*(?:No\.?|Number)|Reg(?:\.|istration)?\s*No\.?)\s*[:.\-#]?\s*([A-Z0-9][A-Z0-9-]{3,19})/i.exec(text);
  return m ? m[1].toUpperCase() : undefined;
}

const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean);

export function parseHospital(text: string): string | undefined {
  const hay = ` ${words(text).join(' ')} `;
  let best: { id: string; score: number } | undefined;
  for (const h of HOSPITALS) {
    const tokens = words(h.name);
    const hit = tokens.filter((t) => hay.includes(` ${t} `)).length;
    const score = hit / tokens.length;
    if (score >= 0.75 && (!best || score > best.score)) best = { id: h.id, score };
  }
  return best?.id;
}

export function extractFields(text: string): ExtractedFields {
  const out: ExtractedFields = {};
  const set = <K extends ExtractedKey>(k: K, v: ExtractedFields[K] | undefined) => {
    if (v !== undefined && v !== '') out[k] = v;
  };
  set('patientName', parsePatient(text));
  set('mrNumber', parseMr(text));
  set('doctorName', parseDoctor(text));
  set('pmdcNumber', parsePmdc(text));
  set('hospitalId', parseHospital(text));
  set('issuedOn', parseDate(text));
  set('bloodGroup', parseBloodGroup(text));
  set('unitsPrescribed', parseUnits(text));
  return out;
}

/** How many of the fields a check depends on were read. A poor layout read is retried with another mode. */
export const CORE_KEYS: ExtractedKey[] = ['bloodGroup', 'unitsPrescribed', 'pmdcNumber', 'issuedOn'];
export const coreRead = (text: string): number => {
  const f = extractFields(text);
  return CORE_KEYS.filter((k) => f[k] !== undefined).length;
};
