import { beforeEach, describe, expect, it } from 'vitest';
import { DEMO_REVIEWER, LocalAuth } from '../src/auth/localAuth';
import { RequestRefusedError, RequestRejectedError } from '../src/data';
import { LocalRepository } from '../src/data/localRepository';
import { hashFile, type DocumentReading } from '../src/workflow';
import type { BloodGroup } from '../src/engine';

/**
 * Attacks on the request pipeline, one per test, run through the same code the app uses. Each test names the
 * scheme, what the attacker does, and what must happen. A request ends as one of: refused (nothing saved),
 * Rejected (saved closed, appealable), Review (held for a person), Unverified (goes to donors, marked),
 * Verified, or an input error (the form is not accepted).
 */

class MemoryStorage implements Storage {
  private m = new Map<string, string>();
  get length() { return this.m.size; }
  clear() { this.m.clear(); }
  getItem(k: string) { return this.m.get(k) ?? null; }
  key(i: number) { return [...this.m.keys()][i] ?? null; }
  removeItem(k: string) { this.m.delete(k); }
  setItem(k: string, v: string) { this.m.set(k, v); }
}

let now: number;
let repo: LocalRepository;
let auth: LocalAuth;
let mr = 0;
const today = () => new Date(now).toISOString().slice(0, 10);
const daysAgo = (n: number) => new Date(now - n * 86_400_000).toISOString().slice(0, 10);

async function signUp(email: string) {
  await auth.signOut();
  await auth.signUp({ role: 'recipient', email, password: 'secret123', fullName: 'Some Person' });
}
const signIn = async (email: string, password = 'secret123') => { await auth.signOut(); await auth.signIn(email, password); };

beforeEach(async () => {
  now = Date.parse('2026-10-19T09:00:00Z');
  repo = new LocalRepository(() => now);
  auth = new LocalAuth(repo, new MemoryStorage());
  mr = 0;
  await signUp('attacker@example.com');
});

async function patient(over: { name?: string; mrNumber?: string; group?: BloodGroup } = {}) {
  mr += 1;
  return repo.savePatient({ fullName: over.name ?? 'Ali Raza', mrNumber: over.mrNumber ?? `CGH-${2000 + mr}`, hospitalId: 'H-CGH', bloodGroup: over.group ?? 'A+', birthYear: 1980 });
}

interface Attack {
  patientId: string;
  file?: Blob;
  pHash?: string | null;
  pmdc?: string;
  doctor?: string;
  issuedOn?: string;
  units?: number;
  prescribed?: number;
  group?: BloodGroup;
  type?: 'application/pdf' | 'image/png';
  /** What the browser's OCR claims the document says. `undefined` = it says what was typed; null = OCR skipped. */
  reading?: DocumentReading | null;
}

async function send(a: Attack) {
  const file = a.file ?? new Blob([`rx ${Math.random()}`], { type: a.type ?? 'application/pdf' });
  const units = a.units ?? 1;
  const prescribed = a.prescribed ?? units;
  const pmdc = a.pmdc ?? '10234-P';
  const issuedOn = a.issuedOn ?? today();
  const group = a.group ?? 'A+';
  const reading: DocumentReading | null = a.reading !== undefined ? a.reading : {
    engine: 'test', confidence: 92, fields: { bloodGroup: group, unitsPrescribed: prescribed, pmdcNumber: pmdc, issuedOn },
  };
  return repo.submitRequest({
    patientId: a.patientId, file, units, urgency: 'Urgent', reading,
    prescription: {
      doctorName: a.doctor ?? 'Dr. Sana Malik', pmdcNumber: pmdc, hospitalId: 'H-CGH', issuedOn, bloodGroup: group,
      unitsPrescribed: prescribed, diagnosis: 'Anaemia',
      document: { name: 'rx', type: file.type as 'application/pdf', size: file.size, hash: await hashFile(file), pHash: a.pHash ?? null },
    },
  });
}

/** How the request ended, as one word. */
async function outcome(run: Promise<{ verification: string }>): Promise<string> {
  try {
    return (await run).verification;
  } catch (e) {
    if (e instanceof RequestRefusedError) return 'Refused';
    if (e instanceof RequestRejectedError) return 'Input error';
    throw e;
  }
}

const codes = async (run: Promise<{ flags: { code: string }[] }>) => (await run).flags.map((f) => f.code);

describe('attacks on the prescription itself', () => {
  it('1. one scanned prescription used by a second account for another patient is refused', async () => {
    const stolen = new Blob(['a real prescription scan'], { type: 'application/pdf' });
    await send({ patientId: (await patient()).id, file: stolen });
    await signUp('thief@example.com');
    expect(await outcome(send({ patientId: (await patient({ name: 'Bilal Khan' })).id, file: stolen }))).toBe('Refused');
  });

  it('2. one account reusing its own prescription for a different patient is refused', async () => {
    const file = new Blob(['one prescription'], { type: 'application/pdf' });
    const first = await send({ patientId: (await patient()).id, file });
    await repo.cancelRequest(first.id);
    expect(await outcome(send({ patientId: (await patient({ name: 'Another Person' })).id, file }))).toBe('Refused');
  });

  it('3. a re-photographed copy (different bytes, same picture) is rejected and can be appealed, not accepted', async () => {
    await send({ patientId: (await patient()).id, pHash: 'f0f0f0f0f0f0f0f0' });
    await signUp('thief@example.com');
    const r = await send({ patientId: (await patient({ name: 'Bilal Khan' })).id, pHash: 'f0f0f0f0f0f0f0f1' });
    expect(r.verification).toBe('Rejected');
    expect(r.flags.map((f) => f.code)).toContain('document-lookalike');
  });

  it('4. the typed blood group is changed so it matches the patient, but the document says another group: held for review', async () => {
    const bad: DocumentReading = { engine: 'test', confidence: 92, fields: { bloodGroup: 'B+', unitsPrescribed: 1, pmdcNumber: '10234-P', issuedOn: today() } };
    expect(await outcome(send({ patientId: (await patient()).id, reading: bad }))).toBe('Review');
  });

  it('5. a different PMDC number typed than the one printed is held for review', async () => {
    const bad: DocumentReading = { engine: 'test', confidence: 92, fields: { bloodGroup: 'A+', unitsPrescribed: 1, pmdcNumber: '99999-Z', issuedOn: today() } };
    expect(await outcome(send({ patientId: (await patient()).id, reading: bad }))).toBe('Review');
  });

  it('6. more units typed than the document shows goes ahead only as unverified', async () => {
    const bad: DocumentReading = { engine: 'test', confidence: 92, fields: { bloodGroup: 'A+', unitsPrescribed: 1, pmdcNumber: '10234-P', issuedOn: today() } };
    expect(await outcome(send({ patientId: (await patient()).id, units: 3, prescribed: 3, reading: bad }))).toBe('Unverified');
  });

  it('7. an invented doctor number is marked unverified so donors see the warning', async () => {
    const r = await send({ patientId: (await patient()).id, pmdc: '77777-X', doctor: 'Dr. Made Up' });
    expect(r.verification).toBe('Unverified');
    expect(r.flags.map((f) => f.code)).toContain('unregistered-doctor');
  });

  it('8. a real doctor’s number with a different name is marked unverified', async () => {
    const r = await send({ patientId: (await patient()).id, doctor: 'Dr. Totally Different' });
    expect(r.verification).toBe('Unverified');
    expect(r.flags.map((f) => f.code)).toContain('doctor-name-mismatch');
  });

  it('9. an invented doctor, a stale date and a units mismatch together are held for review', async () => {
    const bad: DocumentReading = { engine: 'test', confidence: 92, fields: { bloodGroup: 'A+', unitsPrescribed: 1, pmdcNumber: '77777-X', issuedOn: daysAgo(12) } };
    expect(await outcome(send({ patientId: (await patient()).id, units: 2, prescribed: 2, pmdc: '77777-X', doctor: 'Dr. Made Up', issuedOn: daysAgo(12), reading: bad }))).toBe('Review');
  });

  it('9b. a document that contradicts the typed blood group and doctor number, from an invented doctor, is refused outright', async () => {
    const bad: DocumentReading = { engine: 'test', confidence: 92, fields: { bloodGroup: 'O-', unitsPrescribed: 1, pmdcNumber: '11111-Q', issuedOn: today() } };
    expect(await outcome(send({ patientId: (await patient()).id, pmdc: '77777-X', doctor: 'Dr. Made Up', reading: bad }))).toBe('Refused');
  });

  it('10. skipping OCR on a photo (so nothing is cross-checked) is not free: it adds to the score', async () => {
    const r = await send({ patientId: (await patient()).id, type: 'image/png', reading: null });
    expect(r.flags.map((f) => f.code)).toContain('ocr-skipped');
    // Alone it still goes ahead (a photo whose OCR failed to load must not block an honest request), but it counts with other signals.
    const withOdd = await send({ patientId: (await patient({ name: 'Second Patient' })).id, type: 'image/png', reading: null, pmdc: '77777-X', doctor: 'Dr. Made Up', issuedOn: daysAgo(12) });
    expect(withOdd.verification).toBe('Review');
  });
});

describe('attacks on dates, units and the patient record', () => {
  it('11. an expired, a future-dated and an over-quantity prescription are not accepted', async () => {
    const p = (await patient()).id;
    expect(await outcome(send({ patientId: p, issuedOn: daysAgo(45) }))).toBe('Input error');
    expect(await outcome(send({ patientId: p, issuedOn: new Date(now + 3 * 86_400_000).toISOString().slice(0, 10) }))).toBe('Input error');
    expect(await outcome(send({ patientId: p, units: 3, prescribed: 2 }))).toBe('Input error');
  });

  it('12. a blood group on the prescription that differs from the patient record is not accepted', async () => {
    expect(await outcome(send({ patientId: (await patient()).id, group: 'B+' }))).toBe('Input error');
  });

  it('13. a second account claiming the same hospital record number with another blood group is rejected, and nothing leaks', async () => {
    await send({ patientId: (await patient({ mrNumber: 'CGH-7777' })).id });
    await signUp('imposter@example.com');
    const imposter = await patient({ mrNumber: 'CGH-7777', group: 'O-' });
    const error = await send({ patientId: imposter.id, group: 'O-' }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RequestRefusedError);
    const flags = (error as RequestRefusedError).flags;
    expect(flags.map((f) => f.code)).toContain('patient-group-conflict');
    expect(flags.map((f) => f.message).join(' ')).not.toMatch(/A\+/);
  });
});

describe('attacks on volume and accounts', () => {
  it('14. spamming requests: the fourth in a day is flagged, the sixth is held for review', async () => {
    const outcomes: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      const r = await send({ patientId: (await patient({ name: `Patient ${i}` })).id });
      outcomes.push(r.verification);
      await repo.cancelRequest(r.id);
    }
    expect(outcomes.slice(0, 3)).toEqual(['Verified', 'Verified', 'Verified']);
    expect(outcomes[3]).toBe('Unverified');
    expect(outcomes[5]).toBe('Review');
  });

  it('15. one doctor’s number used by many different accounts in a day is flagged', async () => {
    const seen: string[][] = [];
    for (let i = 0; i < 10; i += 1) {
      await signUp(`account${i}@example.com`);
      seen.push(await codes(send({ patientId: (await patient({ name: `Person ${i}` })).id })));
    }
    // A busy consultant signs several requisitions a day, so a few accounts is normal.
    expect(seen[0]).not.toContain('doctor-burst');
    expect(seen[7]).not.toContain('doctor-burst');
    expect(seen[9]).toContain('doctor-burst');
  });

  it('16. an account a reviewer confirmed as fraud cannot raise another request', async () => {
    const p = await patient();
    const r = await send({ patientId: p.id, reading: { engine: 'test', confidence: 92, fields: { bloodGroup: 'B+', unitsPrescribed: 1, pmdcNumber: '99999-Z', issuedOn: today() } }, pmdc: '99999-Z', doctor: 'Dr. Nobody' });
    expect(r.verification).toBe('Review');
    await signIn(DEMO_REVIEWER.email, DEMO_REVIEWER.password);
    const [c] = await repo.listReviewCases();
    await repo.decideReview(c.id, 'Fraud', 'The ward has no such patient.');
    await signIn('attacker@example.com');
    expect(await outcome(send({ patientId: (await patient({ name: 'New Patient' })).id }))).toBe('Refused');
  });

  it('17. a second request for a patient who already has one open is not accepted', async () => {
    const p = (await patient()).id;
    await send({ patientId: p });
    expect(await outcome(send({ patientId: p }))).toBe('Input error');
  });

  it('18. a poor-quality photo is asked to be retaken, never treated as fraud', async () => {
    const blur: DocumentReading = { engine: 'test', confidence: 18, fields: { bloodGroup: 'B+' } };
    const r = await send({ patientId: (await patient()).id, type: 'image/png', reading: blur });
    // Not fraud, so never refused or held, but donors are told it is unverified.
    expect(r.verification).toBe('Unverified');
    expect(r.flags.map((f) => f.code)).toEqual(['ocr-unread']);
  });
});
