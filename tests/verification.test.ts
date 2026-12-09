import { describe, expect, it } from 'vitest';
import {
  BURST_LIMIT, NO_HISTORY, decide, detectFlags, riskScore, validateRequest, weightOf, type Flag, type RequestInput,
} from '../src/workflow';

const NOW = new Date('2026-10-19T09:00:00Z');
const HASH = 'a'.repeat(64);

const GOOD_READING = { fields: { bloodGroup: 'A+', unitsPrescribed: 2, pmdcNumber: '10234-P', issuedOn: '2026-10-18' }, confidence: 90, engine: 'test' } as const;

function input(overrides: { patient?: Partial<RequestInput['patient']>; prescription?: Partial<RequestInput['prescription']>; units?: number; urgency?: RequestInput['urgency']; reading?: RequestInput['reading'] } = {}): RequestInput {
  return {
    reading: overrides.reading === undefined ? { ...GOOD_READING, fields: { ...GOOD_READING.fields } } as RequestInput['reading'] : overrides.reading,
    units: overrides.units ?? 2,
    urgency: overrides.urgency ?? 'Urgent',
    patient: { fullName: 'Ali Raza', mrNumber: 'CGH-2026-0042', hospitalId: 'H-CGH', bloodGroup: 'A+', birthYear: 1980, ...overrides.patient },
    prescription: {
      doctorName: 'Dr. Sana Malik', pmdcNumber: '10234-P', hospitalId: 'H-CGH', issuedOn: '2026-10-18', bloodGroup: 'A+',
      unitsPrescribed: 2, diagnosis: 'Post-operative anaemia',
      document: { name: 'rx.pdf', type: 'application/pdf', size: 120_000, hash: HASH },
      ...overrides.prescription,
    },
  };
}

describe('request validation', () => {
  it('accepts a complete, consistent request', () => {
    expect(validateRequest(input(), NO_HISTORY, NOW)).toEqual({});
  });

  it('requires a prescription document of an allowed type and size', () => {
    expect(validateRequest(input({ prescription: { document: null } }), NO_HISTORY, NOW).document).toMatch(/Attach/);
    const doc = { name: 'x.exe', type: 'application/x-msdownload', size: 10, hash: HASH };
    expect(validateRequest(input({ prescription: { document: doc } }), NO_HISTORY, NOW).document).toMatch(/PDF/);
    const big = { name: 'x.pdf', type: 'application/pdf', size: 6 * 1024 * 1024, hash: HASH };
    expect(validateRequest(input({ prescription: { document: big } }), NO_HISTORY, NOW).document).toMatch(/5 MB/);
    const empty = { name: 'x.pdf', type: 'application/pdf', size: 0, hash: HASH };
    expect(validateRequest(input({ prescription: { document: empty } }), NO_HISTORY, NOW).document).toMatch(/empty/);
  });

  it('refuses more units than the doctor prescribed', () => {
    expect(validateRequest(input({ units: 3 }), NO_HISTORY, NOW).units).toMatch(/allows 2 units/);
  });

  it('refuses a prescription whose blood group disagrees with the patient record', () => {
    expect(validateRequest(input({ prescription: { bloodGroup: 'B+' } }), NO_HISTORY, NOW).prescriptionGroup).toMatch(/B\+.*A\+/);
  });

  it('checks the PMDC number format and the record number', () => {
    const e = validateRequest(input({ prescription: { pmdcNumber: '12' }, patient: { mrNumber: '?' } }), NO_HISTORY, NOW);
    expect(e.pmdcNumber).toBeDefined();
    expect(e.mrNumber).toBeDefined();
  });

  it('refuses future and expired prescriptions', () => {
    expect(validateRequest(input({ prescription: { issuedOn: '2026-10-20' } }), NO_HISTORY, NOW).issuedOn).toMatch(/future/);
    expect(validateRequest(input({ prescription: { issuedOn: '2026-08-01' } }), NO_HISTORY, NOW).issuedOn).toMatch(/older than 30/);
    expect(validateRequest(input({ prescription: { issuedOn: 'yesterday' } }), NO_HISTORY, NOW).issuedOn).toBeDefined();
  });

  it('refuses an unknown hospital and an implausible birth year', () => {
    const e = validateRequest(input({ patient: { hospitalId: 'H-NOPE', birthYear: 1850 } }), NO_HISTORY, NOW);
    expect(e.hospitalId).toBeDefined();
    expect(e.birthYear).toBeDefined();
  });

  it('blocks a second open request for the same patient', () => {
    expect(validateRequest(input(), { ...NO_HISTORY, openForPatient: 1 }, NOW).duplicate).toMatch(/already has an open request/);
  });

  it('refuses zero, fractional and too many units', () => {
    for (const units of [0, 1.5, 5]) {
      expect(validateRequest(input({ units, prescription: { unitsPrescribed: 10 } }), NO_HISTORY, NOW).units).toBeDefined();
    }
  });
});

describe('fraud and misuse flags', () => {
  it('raises nothing for a clean request from a registered doctor whose document agrees', () => {
    expect(detectFlags(input(), NO_HISTORY, NOW)).toEqual([]);
  });

  it('flags a reused prescription document as high severity', () => {
    const flags = detectFlags(input(), { ...NO_HISTORY, documentUses: 2 }, NOW);
    expect(flags).toEqual([expect.objectContaining({ code: 'document-reused', severity: 'high' })]);
  });

  it('flags a look-alike file, one that is not byte-identical but looks the same, as high severity', () => {
    const flags = detectFlags(input(), { ...NO_HISTORY, nearDuplicateUses: 1 }, NOW);
    expect(flags).toEqual([expect.objectContaining({ code: 'document-lookalike', severity: 'high' })]);
  });

  it('only notes a shared form layout when the details differ, and never refuses it', () => {
    const flags = detectFlags(input(), { ...NO_HISTORY, nearTemplateUses: 1 }, NOW);
    expect(flags).toEqual([expect.objectContaining({ code: 'document-lookalike', severity: 'medium', weight: 30 })]);
    expect(decide(flags)).toBe('Unverified');
  });

  it('flags a record number seen with another blood group without saying which group', () => {
    const flags = detectFlags(input(), { ...NO_HISTORY, patientGroups: ['A+', 'O-'] }, NOW);
    expect(flags.map((f) => f.code)).toEqual(['patient-group-conflict']);
    expect(flags[0].message).not.toMatch(/O-|A\+/);
  });

  it('flags a burst of requests, a flagged account, an old prescription and an unknown doctor', () => {
    const flags = detectFlags(
      input({ prescription: { issuedOn: '2026-10-05', pmdcNumber: '99999-Z' }, reading: { fields: {}, confidence: 90, engine: 'test' } }),
      { ...NO_HISTORY, requestsLast24h: BURST_LIMIT, accountFlagged: true },
      NOW,
    );
    expect(flags.map((f) => f.code).sort()).toEqual(['account-flagged', 'ocr-unread', 'request-burst', 'stale-prescription', 'unregistered-doctor']);
  });

  it('notes a doctor registered elsewhere and a prescription from another hospital', () => {
    const base = { doctorName: 'Dr. Ayesha Khan', pmdcNumber: '31455-F' };
    const read = { ...GOOD_READING, fields: { ...GOOD_READING.fields, pmdcNumber: '31455-F' } } as RequestInput['reading'];
    const flags = detectFlags(input({ prescription: { ...base, hospitalId: 'H-FMC' }, reading: read }), NO_HISTORY, NOW);
    expect(flags.map((f) => f.code).sort()).toEqual(['hospital-mismatch']);
    const elsewhere = detectFlags(input({ prescription: base, reading: read }), NO_HISTORY, NOW);
    expect(elsewhere.map((f) => [f.code, f.severity])).toEqual([['doctor-elsewhere', 'low']]);
  });

  it('flags a PMDC number that belongs to a different doctor than the name entered', () => {
    const flags = detectFlags(input({ prescription: { doctorName: 'Dr. Totally Different' } }), NO_HISTORY, NOW);
    expect(flags.map((f) => f.code)).toEqual(['doctor-name-mismatch']);
    // A small slip in spelling is forgiven.
    expect(detectFlags(input({ prescription: { doctorName: 'Dr Sana Malick' } }), NO_HISTORY, NOW)).toEqual([]);
  });

  it('notes many units on a routine request', () => {
    const flags = detectFlags(
      input({ units: 3, urgency: 'Routine', prescription: { unitsPrescribed: 4 }, reading: { ...GOOD_READING, fields: { ...GOOD_READING.fields, unitsPrescribed: 4 } } as RequestInput['reading'] }),
      NO_HISTORY, NOW,
    );
    expect(flags.map((f) => f.code)).toEqual(['many-units']);
  });
});

describe('document cross-check', () => {
  const withFields = (fields: Record<string, unknown>, confidence = 90) => ({ fields, confidence, engine: 'test' }) as RequestInput['reading'];

  it('flags each scored field the document contradicts, with both values in the reason', () => {
    const flags = detectFlags(
      input({ reading: withFields({ bloodGroup: 'B+', unitsPrescribed: 3, pmdcNumber: '10234-P', issuedOn: '2026-10-18' }) }),
      NO_HISTORY, NOW,
    );
    expect(flags.map((f) => f.code)).toEqual(['ocr-mismatch', 'ocr-mismatch']);
    expect(flags[0].message).toMatch(/Blood group.*A\+.*B\+/);
    expect(flags[1].message).toMatch(/Units.*2.*3/);
  });

  it('treats a poor read as a request for a clearer photo, never as a mismatch', () => {
    const flags = detectFlags(input({ reading: withFields({ bloodGroup: 'B+' }, 20) }), NO_HISTORY, NOW);
    expect(flags.map((f) => f.code)).toEqual(['ocr-unread']);
    expect(decide(flags)).toBe('Unverified');
  });

  it('treats three unread scored fields the same way', () => {
    const flags = detectFlags(input({ reading: withFields({ bloodGroup: 'B+' }) }), NO_HISTORY, NOW);
    expect(flags.map((f) => f.code)).toEqual(['ocr-unread']);
  });

  it('does not penalise a field the document simply does not show', () => {
    const flags = detectFlags(input({ reading: withFields({ bloodGroup: 'A+', unitsPrescribed: 2, issuedOn: '2026-10-18' }) }), NO_HISTORY, NOW);
    expect(flags).toEqual([]);
  });

  it('notes, lightly, that a document was not read at all', () => {
    const flags = detectFlags(input({ reading: null }), NO_HISTORY, NOW);
    expect(flags.map((f) => f.code)).toEqual(['ocr-skipped']);
    expect(decide(flags)).toBe('Verified');
  });
});

describe('risk score and decision', () => {
  const flag = (code: Flag['code'], severity: Flag['severity'] = 'medium'): Flag => ({ code, severity, message: '' });

  it('weights each signal, falling back to its severity for a code with no weight of its own', () => {
    expect(weightOf(flag('document-reused', 'high'))).toBe(100);
    expect(weightOf(flag('ocr-mismatch'))).toBe(40);
    expect(weightOf({ ...flag('ocr-mismatch'), weight: 7 })).toBe(7);
    expect(riskScore([flag('ocr-mismatch'), flag('request-burst')])).toBe(65);
  });

  it('verifies a request with no flags or only light ones', () => {
    expect(decide([])).toBe('Verified');
    expect(decide([flag('many-units', 'low')])).toBe('Verified');
    expect(decide([flag('stale-prescription')])).toBe('Verified');
  });

  it('lets one or two moderate signals go ahead as unverified, so a legitimate odd detail is not refused', () => {
    expect(decide([flag('request-burst')])).toBe('Unverified');
    expect(decide([flag('request-burst'), flag('stale-prescription')])).toBe('Unverified');
  });

  it('holds a request for review once the score reaches 60', () => {
    expect(decide([flag('ocr-mismatch'), flag('unregistered-doctor')])).toBe('Review');
    expect(decide([flag('ocr-mismatch'), flag('request-burst')])).toBe('Review');
  });

  it('refuses a request with a serious flag', () => {
    for (const code of ['document-reused', 'document-lookalike', 'patient-group-conflict', 'account-flagged'] as const) {
      expect(decide([flag(code, 'high')])).toBe('Rejected');
    }
  });

  it('refuses a request whose moderate signals add up to 100', () => {
    expect(decide([flag('ocr-mismatch'), flag('ocr-mismatch'), flag('unregistered-doctor')])).toBe('Rejected');
  });
});
