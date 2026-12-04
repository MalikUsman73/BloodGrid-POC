import { beforeEach, describe, expect, it } from 'vitest';
import { DEMO_ADMIN, LocalAuth } from '../../src/auth/localAuth';
import { RequestRefusedError } from '../../src/data';
import { HttpRepository } from '../../src/data/httpRepository';
import { LocalRepository } from '../../src/data/localRepository';
import type { RoundInput } from '../../src/data/types';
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

/**
 * The web app's HttpRepository talking to the real API app, in one process: the API is called through
 * its fetch handler and runs on LocalRepository. This is the contract test for both sides at once.
 */
let local: LocalRepository;
let auth: LocalAuth;
let token: string | null;
let http: HttpRepository;
let app: ReturnType<typeof createApp>;

const fetch_ = (method: string, path: string, body?: unknown) =>
  app.request(path, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });

beforeEach(() => {
  local = new LocalRepository();
  auth = new LocalAuth(local, new MemoryStorage());
  token = null;
  app = createApp({
    corsOrigins: [],
    async authenticate(t) {
      if (!t.startsWith('t-')) throw new Error('bad');
      return { userId: t.slice(2) };
    },
    repoFor(_t, userId) {
      local.setUser(userId);
      return local;
    },
  });
  http = new HttpRepository('http://api.test', async () => token, async (input, init) => app.request(String(input).replace("http://api.test", ""), init));
});

async function as(role: 'recipient' | 'donor', email: string) {
  const r = await auth.signUp({
    role, email, password: 'secret123', fullName: 'Some Person',
    ...(role === 'donor' ? { donor: { bloodGroup: 'A+' as const, sector: 'G-8' } } : {}),
  });
  if (r.status !== 'signed-in') throw new Error('expected sign-in');
  token = `t-${r.profile.id}`;
  return r.profile.id;
}

async function raise(mr: string, units = 1) {
  const patient = await http.savePatient({ fullName: 'Pat Ient', mrNumber: mr, hospitalId: 'H-CGH', bloodGroup: 'A+', birthYear: 1980 });
  const file = new Blob([`rx ${mr}`], { type: 'application/pdf' });
  return http.submitRequest({
    patientId: patient.id, file, units, urgency: 'Urgent',
    prescription: {
      doctorName: 'Dr. Sana Malik', pmdcNumber: '10234-P', hospitalId: 'H-CGH', issuedOn: new Date().toISOString().slice(0, 10),
      bloodGroup: 'A+', unitsPrescribed: units, diagnosis: '',
      document: { name: 'rx.pdf', type: 'application/pdf', size: file.size, hash: await hashFile(file) },
    },
  });
}

const audit: RoundInput['audit'] = {
  algorithm: 'pareto', engineVersion: 'test', poolHash: 'x', poolSize: 1, eligibleSize: 1, frontSize: 1, evaluated: 1, shortlisted: false,
  objectives: { travel: 1, recovery: 100, fulfilment: 0.9, preservation: 0 },
};

describe('HttpRepository against the API', () => {
  it('runs the whole request flow: raise, match a donor, donor accepts, seeker confirms', async () => {
    await as('donor', 'd@example.com');
    const donorToken = token;
    const code = (await http.donorProfile())!.code;
    await auth.signOut();
    await as('recipient', 'r@example.com');
    const recipientToken = token;

    const { id } = await raise('CGH-1');
    // The server would pick the donors; here the test places our donor so the rest of the flow is predictable.
    const me = (await http.getPool('G-8')).donors.find((d) => d.code === code)!;
    expect(await local.recordRound({ requestId: id, donors: [{ donorId: me.id, rank: 1, p: 0.5, cost: 0 }], audit })).toBe('Awaiting response');
    expect((await http.getRequest(id))?.donors).toHaveLength(1);
    expect(await http.listRequests()).toHaveLength(1);

    token = donorToken;
    const [offer] = await http.donorOffers();
    expect(offer.state).toBe('Sent');
    expect(await http.respond(offer.id, 'Accepted')).toBe('Confirmed');

    token = recipientToken;
    const row = (await http.getRequest(id))!.donors[0];
    await http.confirmDonation(row.id, 'Donated', 'Thank you');
    expect((await http.getRequest(id))!.donors[0].state).toBe('Donated');
    expect(await http.getRequest('does-not-exist')).toBeNull();
  });

  it('gives a donor their own profile and offers', async () => {
    await as('donor', 'd@example.com');
    const profile = await http.donorProfile();
    expect(profile?.group).toBe('A+');
    await http.setAvailability(false);
    expect((await http.donorProfile())?.available).toBe(false);
    expect(await http.donorOffers()).toEqual([]);
  });

  it('turns a refused request back into RequestRefusedError with its flags', async () => {
    await as('recipient', 'r@example.com');
    await raise('CGH-1');
    const file = new Blob(['rx CGH-1'], { type: 'application/pdf' }); // same bytes as the first request
    const patient = await http.savePatient({ fullName: 'Other P', mrNumber: 'CGH-2', hospitalId: 'H-CGH', bloodGroup: 'A+', birthYear: 1981 });
    await expect(http.submitRequest({
      patientId: patient.id, file, units: 1, urgency: 'Urgent',
      prescription: {
        doctorName: 'Dr. Sana Malik', pmdcNumber: '10234-P', hospitalId: 'H-CGH', issuedOn: new Date().toISOString().slice(0, 10),
        bloodGroup: 'A+', unitsPrescribed: 1, diagnosis: '',
        document: { name: 'rx.pdf', type: 'application/pdf', size: file.size, hash: await hashFile(file) },
      },
    })).rejects.toBeInstanceOf(RequestRefusedError);
  });

  it('asks the server to run a matching round, and it picks and notifies donors', async () => {
    await as('donor', 'd@example.com');
    await auth.signOut();
    await as('recipient', 'r@example.com');
    const { id } = await raise('CGH-1');
    const round = await http.runMatching!(id);
    expect(round.status).toBe('Awaiting response');
    expect(round.outcome.selected.length).toBeGreaterThan(0);
    expect((await http.getRequest(id))?.donors).toHaveLength(round.outcome.selected.length);
  });

  it('does not let a client choose donors: the server picks them, and a client list is refused', async () => {
    await as('donor', 'd@example.com');
    await auth.signOut();
    await as('recipient', 'r@example.com');
    const { id } = await raise('CGH-1');
    const pool = await http.getPool('G-8');
    const donor = pool.donors.find((d) => d.available && d.group === 'A+' && d.heldBy === null)!;
    await expect(http.recordRound({ requestId: id, donors: [{ donorId: donor.id, rank: 1, p: 1, cost: 0 }], audit })).rejects.toThrow(/chosen by the server/);
    // The raw route is gone, so a hand-made call cannot do it either.
    const raw = await fetch_('POST', `/v1/requests/${id}/rounds`, { donors: [{ donorId: donor.id, rank: 1, p: 1, cost: 0 }], audit });
    expect(raw.status).toBe(404);
    expect((await http.getRequest(id))?.donors).toHaveLength(0);
    // Someone else's request cannot be matched by a stranger.
    await auth.signOut();
    await as('recipient', 'other@example.com');
    await expect(http.runMatching!(id)).rejects.toThrow();
  });

  it('says plainly when the server cannot be reached or refuses', async () => {
    const down = new HttpRepository('http://api.test', async () => null, async () => { throw new TypeError('fetch failed'); });
    await expect(down.listPatients()).rejects.toThrow(/Could not reach the BloodGrid server/);
    token = null;
    await expect(http.listPatients()).rejects.toThrow(/Sign in/);
  });

  it('carries the admin portal end to end', async () => {
    await as('recipient', 'r@example.com');
    await expect(http.adminOverview()).rejects.toThrow(/cannot do this/);
    await auth.signOut();
    const admin = await auth.signIn(DEMO_ADMIN.email, DEMO_ADMIN.password);
    token = `t-${admin.id}`;
    expect((await http.adminOverview()).users.total).toBeGreaterThanOrEqual(3);
    const id = await http.adminSaveBank({ name: 'Lakeside Blood Bank', sector: 'G-7', kind: 'Non-profit', active: true });
    expect((await http.adminBanks()).some((b) => b.id === id)).toBe(true);
    await expect(http.adminSaveBank({ name: 'X', sector: 'G-7', kind: 'Hospital', active: true })).rejects.toThrow(/3 to 80/);
    expect((await http.adminActions())[0].action).toBe('add-bank');
  });
});
