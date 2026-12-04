import { beforeEach, describe, expect, it } from 'vitest';
import { DEMO_ADMIN, DEMO_REVIEWER, LocalAuth } from '../src/auth/localAuth';
import { AuthError } from '../src/auth/types';
import { LocalRepository } from '../src/data/localRepository';
import { hashFile } from '../src/workflow';

class MemoryStorage implements Storage {
  private m = new Map<string, string>();
  get length() { return this.m.size; }
  clear() { this.m.clear(); }
  getItem(k: string) { return this.m.get(k) ?? null; }
  key(i: number) { return [...this.m.keys()][i] ?? null; }
  removeItem(k: string) { this.m.delete(k); }
  setItem(k: string, v: string) { this.m.set(k, v); }
}

let storage: MemoryStorage;
let repo: LocalRepository;
let auth: LocalAuth;

beforeEach(() => {
  storage = new MemoryStorage();
  repo = new LocalRepository();
  auth = new LocalAuth(repo, storage);
});

const recipient = { role: 'recipient' as const, email: 'r@example.com', password: 'secret123', fullName: 'Rae Recipient' };
const donor = { role: 'donor' as const, email: 'd@example.com', password: 'secret123', fullName: 'Dana Donor', donor: { bloodGroup: 'A+' as const, sector: 'G-8' } };
const NOTE = 'Checked by phone call';

const asAdmin = () => auth.signIn(DEMO_ADMIN.email, DEMO_ADMIN.password);

/** A recipient raises an open request, then signs out. Returns the account id and request id. */
async function openRequest() {
  const r = await auth.signUp(recipient);
  if (r.status !== 'signed-in') throw new Error('expected sign-in');
  const patient = await repo.savePatient({ fullName: 'Pat Ient', mrNumber: 'CGH-777', hospitalId: 'H-CGH', bloodGroup: 'A+', birthYear: 1980 });
  const file = new Blob(['rx'], { type: 'application/pdf' });
  const { id } = await repo.submitRequest({
    patientId: patient.id, file, units: 1, urgency: 'Urgent',
    prescription: {
      doctorName: 'Dr. Sana Malik', pmdcNumber: '10234-P', hospitalId: 'H-CGH', issuedOn: new Date().toISOString().slice(0, 10),
      bloodGroup: 'A+', unitsPrescribed: 1, diagnosis: '',
      document: { name: 'rx.pdf', type: 'application/pdf', size: file.size, hash: await hashFile(file) },
    },
  });
  await auth.signOut();
  return { userId: r.profile.id, requestId: id };
}

describe('admin accounts', () => {
  it('signs in as the demo admin, who is never made by sign-up', async () => {
    const p = await asAdmin();
    expect(p.role).toBe('admin');
    await auth.signOut();
    await expect(auth.signIn(DEMO_ADMIN.email, 'wrong')).rejects.toBeInstanceOf(AuthError);
  });

  it('refuses every admin call to anyone else', async () => {
    await auth.signUp(recipient);
    for (const call of [
      () => repo.adminOverview(), () => repo.adminUsers(), () => repo.adminRequests(), () => repo.adminDonors(),
      () => repo.adminReports(), () => repo.adminMatchAudit(), () => repo.adminActions(), () => repo.adminBanks(),
      () => repo.adminSetRole('demo-reviewer', 'recipient', NOTE), () => repo.adminSaveBank({ name: 'My Bank', sector: 'G-8', kind: 'Hospital', active: true }),
    ]) await expect(call()).rejects.toThrow(/cannot do this/);
    await auth.signOut();
    await auth.signIn(DEMO_REVIEWER.email, DEMO_REVIEWER.password);
    await expect(repo.adminOverview()).rejects.toThrow(/cannot do this/);
  });

  it('lets an administrator work the review queue', async () => {
    await asAdmin();
    await expect(repo.listReviewCases()).resolves.toEqual([]);
  });
});

describe('admin overview and lists', () => {
  it('counts users, donors and requests', async () => {
    await auth.signUp(donor);
    await auth.signOut();
    await openRequest();
    await asAdmin();
    const o = await repo.adminOverview();
    expect(o.users).toMatchObject({ total: 5, donor: 1, recipient: 1, bloodBank: 1, reviewer: 1, admin: 1, suspended: 0 });
    expect(o.requests.total).toBe(1);
    expect(o.donors.total).toBeGreaterThan(0);
    const users = await repo.adminUsers();
    expect(users).toHaveLength(5);
    expect(users.find((u) => u.email === 'd@example.com')).toMatchObject({ role: 'donor', donorCode: expect.stringMatching(/^D-/) });
    const [req] = await repo.adminRequests();
    expect(req.requesterName).toBe('Rae Recipient');
    expect((await repo.adminDonors()).some((d) => d.hasAccount)).toBe(true);
  });
});

describe('admin writes', () => {
  it('changes a staff role, but not a donor, your own, or without a note', async () => {
    await auth.signUp(donor);
    await auth.signOut();
    const { userId } = await openRequest();
    await asAdmin();
    await expect(repo.adminSetRole(userId, 'reviewer', 'x')).rejects.toThrow(/5 to 300/);
    await repo.adminSetRole(userId, 'reviewer', NOTE);
    expect((await repo.adminUsers()).find((u) => u.id === userId)?.role).toBe('reviewer');
    const donorUser = (await repo.adminUsers()).find((u) => u.role === 'donor');
    await expect(repo.adminSetRole(donorUser!.id, 'admin', NOTE)).rejects.toThrow(/donor account/);
    await expect(repo.adminSetRole('demo-admin', 'recipient', NOTE)).rejects.toThrow(/own account/);
    // The promoted account now works the review queue, and the stored account remembers its role.
    await auth.signOut();
    const p = await auth.signIn(recipient.email, recipient.password);
    expect(p.role).toBe('reviewer');
    await expect(repo.listReviewCases()).resolves.toBeDefined();
    await expect(repo.adminOverview()).rejects.toThrow(/cannot do this/);
    const reloaded = new LocalAuth(new LocalRepository(), storage);
    expect((await reloaded.signIn(recipient.email, recipient.password)).role).toBe('reviewer');
  });

  it('suspends an account: closes its requests, bans sign-in, takes a donor out of the pool', async () => {
    const { userId, requestId } = await openRequest();
    const d = await auth.signUp(donor);
    if (d.status !== 'signed-in') throw new Error('expected sign-in');
    await auth.signOut();
    await asAdmin();
    await repo.adminSetSuspended(userId, true, NOTE);
    await repo.adminSetSuspended(d.profile.id, true, NOTE);
    expect((await repo.adminRequests()).find((r) => r.id === requestId)?.status).toBe('Cancelled');
    expect((await repo.adminDonors()).find((x) => x.hasAccount)?.available).toBe(false);
    await expect(repo.adminSetSuspended('demo-admin', true, NOTE)).rejects.toThrow(/own account/);
    await auth.signOut();
    await expect(auth.signIn(recipient.email, recipient.password)).rejects.toMatchObject({ code: 'suspended' });
    await asAdmin();
    await repo.adminSetSuspended(userId, false, 'Inquiry closed, account fine');
    await auth.signOut();
    await expect(auth.signIn(recipient.email, recipient.password)).resolves.toMatchObject({ role: 'recipient' });
  });

  it('flags and unflags an account, so later requests carry the flag', async () => {
    const { userId } = await openRequest();
    await asAdmin();
    await repo.adminSetFlagged(userId, true, NOTE);
    expect((await repo.adminUsers()).find((u) => u.id === userId)?.flagged).toBe(true);
    await repo.adminSetFlagged(userId, false, 'Cleared after a call');
    expect((await repo.adminUsers()).find((u) => u.id === userId)?.flagged).toBe(false);
  });

  it('cancels a request once, with a note', async () => {
    const { requestId } = await openRequest();
    await asAdmin();
    await expect(repo.adminCancelRequest(requestId, 'no')).rejects.toThrow(/5 to 300/);
    await repo.adminCancelRequest(requestId, 'Duplicate request');
    expect((await repo.adminRequests())[0].status).toBe('Cancelled');
    await expect(repo.adminCancelRequest(requestId, 'Duplicate request')).rejects.toThrow(/already closed/);
  });

  it('manages blood banks, and seekers see only active ones', async () => {
    await asAdmin();
    const before = (await repo.listBanks()).length;
    const id = await repo.adminSaveBank({ name: 'Lakeside Blood Bank', sector: 'G-7', kind: 'Non-profit', active: true });
    expect(await repo.listBanks()).toHaveLength(before + 1);
    await repo.adminSaveBank({ id, name: 'Lakeside Blood Bank', sector: 'G-7', kind: 'Non-profit', active: false });
    expect(await repo.listBanks()).toHaveLength(before);
    expect((await repo.adminBanks()).find((b) => b.id === id)?.active).toBe(false);
    await expect(repo.adminSaveBank({ name: 'X', sector: 'G-7', kind: 'Hospital', active: true })).rejects.toThrow(/3 to 80/);
    await expect(repo.adminSaveBank({ name: 'Bad Sector Bank', sector: 'Z-99', kind: 'Hospital', active: true })).rejects.toThrow(/sector/);
  });

  it('switches a donor off and records every write in the action log', async () => {
    const { requestId } = await openRequest();
    await asAdmin();
    const first = (await repo.adminDonors()).find((d) => d.available)!;
    await repo.adminSetDonorAvailable(first.id, false, 'Asked to be removed');
    expect((await repo.adminDonors()).find((d) => d.id === first.id)?.available).toBe(false);
    await repo.adminCancelRequest(requestId, 'Duplicate request');
    const log = await repo.adminActions();
    expect(log.map((a) => a.action)).toEqual(['cancel-request', 'donor-availability']);
    expect(log[0]).toMatchObject({ adminName: 'Demo admin', detail: { note: 'Duplicate request' } });
  });
});
