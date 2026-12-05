import { beforeEach, describe, expect, it } from 'vitest';
import { DEMO_ADMIN, DEMO_BANK, DEMO_REVIEWER, LocalAuth } from '../../src/auth/localAuth';
import { LocalRepository } from '../../src/data/localRepository';
import { hashFile } from '../../src/workflow';
import { createApp } from '../src/app';

class MemoryStorage implements Storage {
  private m = new Map<string, string>();
  get length() { return this.m.size; }
  clear() { this.m.clear(); }
  getItem(k: string) { return this.m.get(k) ?? null; }
  key(i: number) { return [...this.m.keys()][i] ?? null; }
  removeItem(k: string) { this.m.delete(k); }
  setItem(k: string, v: string) { this.m.set(k, v); }
}

let repo: LocalRepository;
let auth: LocalAuth;
let app: ReturnType<typeof createApp>;

beforeEach(() => {
  repo = new LocalRepository();
  auth = new LocalAuth(repo, new MemoryStorage());
  app = createApp({
    corsOrigins: [],
    rateLimitPerMin: 100000,
    async authenticate(token) {
      if (!token.startsWith('t-')) throw new Error('bad token');
      return { userId: token.slice(2) };
    },
    repoFor(_t, userId) {
      repo.setUser(userId);
      return repo;
    },
  });
});

const call = (token: string | null, method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

async function account(role: 'recipient' | 'donor', email: string) {
  const r = await auth.signUp({
    role, email, password: 'secret123', fullName: `${role} ${email}`,
    ...(role === 'donor' ? { donor: { bloodGroup: 'A+' as const, sector: 'G-8' } } : {}),
  });
  if (r.status !== 'signed-in') throw new Error('expected sign-in');
  return { token: `t-${r.profile.id}`, id: r.profile.id };
}
async function staff(email: string, password: string) {
  const p = await auth.signIn(email, password);
  return `t-${p.id}`;
}

async function raise(token: string, mr: string, content = `rx ${mr}`, units = 1) {
  const sess = token.slice(2);
  repo.setUser(sess);
  const patient = await repo.savePatient({ fullName: 'Pat Ient', mrNumber: mr, hospitalId: 'H-CGH', bloodGroup: 'A+', birthYear: 1980 });
  const file = new Blob([content], { type: 'application/pdf' });
  return repo.submitRequest({
    patientId: patient.id, file, units, urgency: 'Urgent',
    prescription: {
      doctorName: 'Dr. Sana Malik', pmdcNumber: '10234-P', hospitalId: 'H-CGH', issuedOn: new Date().toISOString().slice(0, 10),
      bloodGroup: 'A+', unitsPrescribed: units, diagnosis: '',
      document: { name: 'rx.pdf', type: 'application/pdf', size: file.size, hash: await hashFile(file) },
    },
  });
}

describe('role escalation', () => {
  it('cannot sign up as staff', async () => {
    for (const role of ['admin', 'reviewer', 'blood_bank']) {
      await expect(auth.signUp({ role: role as never, email: `${role}@x.com`, password: 'secret123', fullName: 'Sneaky' })).rejects.toThrow();
    }
  });

  it('cannot reach routes of another role', async () => {
    const donor = await account('donor', 'd@example.com');
    const seeker = await account('recipient', 'r@example.com');
    for (const t of [donor.token, seeker.token]) {
      for (const [m, p] of [['GET', '/v1/admin/users'], ['GET', '/v1/admin/overview'], ['GET', '/v1/review/cases'], ['GET', '/v1/bank/overview'], ['GET', '/v1/bank/donations']] as const) {
        expect([403, 401]).toContain((await call(t, m, p)).status);
      }
      expect((await call(t, 'POST', '/v1/admin/users/' + donor.id + '/role', { role: 'admin', note: 'make me admin' })).status).not.toBe(200);
      expect((await call(t, 'POST', '/v1/bank/campaigns', { group: 'A+', sectors: [], message: 'Free blood for everyone here' })).status).toBe(403);
    }
    // A donor cannot raise requests, and a seeker cannot act as a donor.
    expect((await call(donor.token, 'GET', '/v1/patients')).status).toBe(403);
    // A seeker has no donor profile, so the offers call must give them nothing, never someone else's offers.
    const asDonor = await call(seeker.token, 'GET', '/v1/donor/offers');
    expect(asDonor.status === 403 || (await asDonor.json()).length === 0).toBe(true);
  });

  it('a reviewer cannot use admin routes, and bank staff cannot use review routes', async () => {
    const reviewer = await staff(DEMO_REVIEWER.email, DEMO_REVIEWER.password);
    expect((await call(reviewer, 'GET', '/v1/admin/users')).status).toBe(403);
    await auth.signOut();
    const bank = await staff(DEMO_BANK.email, DEMO_BANK.password);
    expect((await call(bank, 'GET', '/v1/review/cases')).status).toBe(403);
    expect((await call(bank, 'GET', '/v1/admin/users')).status).toBe(403);
  });

  it('a suspended account is refused everywhere, even with a valid token', async () => {
    const seeker = await account('recipient', 'r@example.com');
    await auth.signOut();
    const admin = await staff(DEMO_ADMIN.email, DEMO_ADMIN.password);
    expect((await call(admin, 'POST', `/v1/admin/users/${seeker.id}/suspend`, { suspended: true, note: 'Fraud inquiry open' })).status).toBe(200);
    const r = await call(seeker.token, 'GET', '/v1/patients');
    expect(r.status).not.toBe(200);
  });
});

describe('reading other people\'s data', () => {
  it('keeps requests, prescriptions and exports private to their owner', async () => {
    const a = await account('recipient', 'a@example.com');
    const b = await account('recipient', 'b@example.com');
    const { id } = await raise(a.token, 'CGH-A1');
    expect((await call(b.token, 'GET', `/v1/requests/${id}`)).status).not.toBe(200);
    expect(await (await call(b.token, 'GET', `/v1/requests/${id}/prescription-url`)).json()).toEqual({ url: null });
    expect((await call(b.token, 'POST', `/v1/requests/${id}/cancel`)).status).not.toBe(200);
    expect((await call(b.token, 'POST', `/v1/requests/${id}/match`)).status).not.toBe(200);
    expect(await (await call(b.token, 'GET', '/v1/requests')).json()).toEqual([]);
    expect(await (await call(b.token, 'GET', '/v1/patients')).json()).toEqual([]);
    const exp = JSON.stringify(await (await call(b.token, 'GET', '/v1/account/export')).json());
    expect(exp).not.toContain('CGH-A1');
    expect(exp).not.toContain('a@example.com');
    // The owner still has it.
    expect((await call(a.token, 'GET', `/v1/requests/${id}`)).status).toBe(200);
  });

  it('never gives a seeker a donor name before acceptance, and no donor sees a seeker request they were not asked', async () => {
    const donor = await account('donor', 'd@example.com');
    const seeker = await account('recipient', 'r@example.com');
    const { id } = await raise(seeker.token, 'CGH-N1');
    const round = await (await call(seeker.token, 'POST', `/v1/requests/${id}/match`)).json();
    expect(JSON.stringify(round)).not.toContain('donor d@example.com');
    const detail = JSON.stringify(await (await call(seeker.token, 'GET', `/v1/requests/${id}`)).json());
    expect(detail).not.toContain('d@example.com');
    expect(detail).not.toContain(`donor ${'d@example.com'}`);
    // A donor who was not matched sees no offers.
    const other = await account('donor', 'other@example.com');
    const offers = (await (await call(other.token, 'GET', '/v1/donor/offers')).json()) as unknown[];
    const mine = (await (await call(donor.token, 'GET', '/v1/donor/offers')).json()) as unknown[];
    expect(offers.length + mine.length).toBeLessThanOrEqual(1);
  });

  it('refuses messages to or from outsiders, and before acceptance', async () => {
    const a = await account('recipient', 'a@example.com');
    const outsider = await account('donor', 'o@example.com');
    const { id } = await raise(a.token, 'CGH-M1');
    expect((await call(outsider.token, 'GET', `/v1/conversations/${id}/messages`)).status).not.toBe(200);
    expect((await call(outsider.token, 'POST', `/v1/conversations/${id}/messages`, { body: 'hello' })).status).not.toBe(200);
    expect((await call(a.token, 'POST', `/v1/conversations/${id}/messages`, { body: 'hello' })).status).not.toBe(200);
  });
});

describe('cheating on requests', () => {
  it('refuses a prescription file that was used before, by anyone', async () => {
    const a = await account('recipient', 'a@example.com');
    const b = await account('recipient', 'b@example.com');
    await raise(a.token, 'CGH-D1', 'same bytes');
    await expect(raise(b.token, 'CGH-D2', 'same bytes')).rejects.toThrow();
    await expect(raise(a.token, 'CGH-D3', 'same bytes')).rejects.toThrow();
  });

  it('refuses a file that does not match the details sent with it', async () => {
    const a = await account('recipient', 'a@example.com');
    repo.setUser(a.id);
    const patient = await repo.savePatient({ fullName: 'Pat Ient', mrNumber: 'CGH-F1', hospitalId: 'H-CGH', bloodGroup: 'A+', birthYear: 1980 });
    const real = new Blob(['the real file'], { type: 'application/pdf' });
    const meta = {
      patientId: patient.id, units: 1, urgency: 'Urgent',
      prescription: {
        doctorName: 'Dr. Sana Malik', pmdcNumber: '10234-P', hospitalId: 'H-CGH', issuedOn: new Date().toISOString().slice(0, 10),
        bloodGroup: 'A+', unitsPrescribed: 1, diagnosis: '',
        document: { name: 'rx.pdf', type: 'application/pdf', size: 3, hash: await hashFile(new Blob(['a different file'])) },
      },
    };
    const form = new FormData();
    form.set('meta', JSON.stringify(meta));
    form.set('file', real, 'rx.pdf');
    const r = await app.request('/v1/requests', { method: 'POST', headers: { Authorization: `Bearer ${a.token}` }, body: form });
    expect(r.status).toBe(400);
  });

  it('does not auto-verify odd prescriptions, and a held request cannot reach donors', async () => {
    const a = await account('recipient', 'a@example.com');
    await account('donor', 'd@example.com');
    repo.setUser(a.id);
    const patient = await repo.savePatient({ fullName: 'Pat Ient', mrNumber: 'CGH-V1', hospitalId: 'H-CGH', bloodGroup: 'A+', birthYear: 1980 });
    const base = async (over: Record<string, unknown>, units = 1) => {
      repo.setUser(a.id);
      const file = new Blob([`rx ${JSON.stringify(over)} ${units}`], { type: 'application/pdf' });
      const hash = await hashFile(file);
      return repo.submitRequest({
        patientId: patient.id, file, units, urgency: 'Urgent',
        prescription: {
          doctorName: 'Dr. Sana Malik', pmdcNumber: '10234-P', hospitalId: 'H-CGH', issuedOn: new Date().toISOString().slice(0, 10),
          bloodGroup: 'A+', unitsPrescribed: 1, diagnosis: '',
          document: { name: 'rx.pdf', type: 'application/pdf', size: file.size, hash },
          ...over,
        },
      } as never);
    };
    const honest = await base({ diagnosis: 'honest' });
    expect(honest.verification).toBe('Verified');
    for (const [label, over, units] of [
      ['more units than prescribed', {}, 3],
      ['an old prescription', { issuedOn: '2020-01-01' }, 1],
      ['another blood group', { bloodGroup: 'B+' }, 1],
      ['a doctor number that is not theirs', { pmdcNumber: '99999-P' }, 1],
    ] as const) {
      const r = await base({ ...over, diagnosis: label }, units).catch(() => null);
      // Either refused outright, or accepted but never auto-verified.
      if (r) expect(['Verified'], label).not.toContain(r.verification);
      if (r && r.verification === 'Review') {
        const m = await call(a.token, 'POST', `/v1/requests/${r.id}/match`);
        expect(m.status, `${label}: held request must not be matched`).not.toBe(200);
      }
    }
    await expect(base({ hospitalId: 'H-NOPE', diagnosis: 'x' })).rejects.toThrow();
  });

  it('refuses malformed bodies and unknown ids without crashing', async () => {
    const a = await account('recipient', 'a@example.com');
    expect((await call(a.token, 'POST', '/v1/patients', { nonsense: true })).status).toBe(400);
    expect((await call(a.token, 'GET', '/v1/requests/does-not-exist')).status).not.toBe(500);
    const bad = await app.request('/v1/patients', { method: 'POST', headers: { Authorization: `Bearer ${a.token}`, 'Content-Type': 'application/json' }, body: '{not json' });
    expect(bad.status).toBe(400);
  });
});

describe('abusing the pool and campaigns', () => {
  it('limits campaigns per bank per day, and spam text is refused', async () => {
    await account('donor', 'd@example.com');
    await auth.signOut();
    const bank = await staff(DEMO_BANK.email, DEMO_BANK.password);
    let refused = 0;
    for (let i = 0; i < 8; i += 1) {
      const r = await call(bank, 'POST', '/v1/bank/campaigns', { group: 'A+', sectors: [], message: `We need A+ donors today ${i}` });
      if (r.status !== 200) refused += 1;
    }
    expect(refused).toBeGreaterThanOrEqual(3);
    expect((await call(bank, 'POST', '/v1/bank/campaigns', { group: 'A+', sectors: [], message: 'hi' })).status).toBe(400);
  });

  it('does not let one donor be contacted without limit by many requests', async () => {
    const donor = await account('donor', 'd@example.com');
    const seeker = await account('recipient', 'r@example.com');
    let contacted = 0;
    for (let i = 0; i < 12; i += 1) {
      const sub = await raise(seeker.token, `CGH-C${i}`, `rx cap ${i}`).catch(() => null);
      if (!sub) continue;
      await call(seeker.token, 'POST', `/v1/requests/${sub.id}/match`);
    }
    const offers = (await (await call(donor.token, 'GET', '/v1/donor/offers')).json()) as { state: string }[];
    contacted = offers.length;
    expect(contacted).toBeLessThanOrEqual(3);
  });
});
