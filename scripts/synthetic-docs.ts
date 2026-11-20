/** Synthetic prescriptions for the evaluation scripts. No real patient data. */
import { HOSPITALS } from '../src/workflow/registry';
import type { TypedFields } from '../src/fraud';

export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const GROUPS = ['O-', 'O+', 'A-', 'A+', 'B-', 'B+', 'AB-', 'AB+'];
const FIRST = ['Ali', 'Sara', 'Bilal', 'Hina', 'Usman', 'Ayesha', 'Zain', 'Maryam', 'Hamza', 'Noor'];
const LAST = ['Raza', 'Khan', 'Malik', 'Ahmed', 'Sheikh', 'Butt', 'Iqbal', 'Hussain', 'Chaudhry', 'Siddiqui'];
const HOSP: Array<[string, string, string]> = HOSPITALS.map((h) => [h.id, h.name.toUpperCase(), h.id.replace('H-', '')]);

export interface Doc { typed: TypedFields; text: string }

export function docMaker(R: () => number) {
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(R() * xs.length)];
  const int = (lo: number, hi: number) => lo + Math.floor(R() * (hi - lo + 1));
  return { pick, int, makeDoc };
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
}
