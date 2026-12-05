import { beforeEach, describe, expect, it } from 'vitest';
import { DEMO_ADMIN, DEMO_BANK, LocalAuth } from '../src/auth/localAuth';
import { LocalRepository } from '../src/data/localRepository';
import { stockStatus } from '../src/data';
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

let now = Date.parse('2026-12-04T10:00:00Z');
let repo: LocalRepository;
let auth: LocalAuth;
beforeEach(() => {
  now = Date.parse('2026-12-04T10:00:00Z');
  repo = new LocalRepository(() => now);
  auth = new LocalAuth(repo, new MemoryStorage());
});

const donorAccount = { role: 'donor' as const, email: 'd@example.com', password: 'secret123', fullName: 'Dana Donor', donor: { bloodGroup: 'A+' as const, sector: 'G-8' } };
const asBank = () => auth.signIn(DEMO_BANK.email, DEMO_BANK.password);

async function signedUpDonor() {
  const r = await auth.signUp(donorAccount);
  if (r.status !== 'signed-in') throw new Error('expected sign-in');
  const user = r.profile.id;
  const code = (await repo.donorProfile())!.code;
  await auth.signOut();
  return { user, code };
}

describe('blood bank access', () => {
  it('refuses every bank call to anyone who is not assigned bank staff', async () => {
    await auth.signUp({ role: 'recipient', email: 'r@example.com', password: 'secret123', fullName: 'Rae Recipient' });
    await expect(repo.bankOverview()).rejects.toThrow('cannot do this');
    await expect(repo.bankSetStock('A+', 5)).rejects.toThrow('cannot do this');
    await expect(repo.bankCreateCampaign({ group: 'A+', sectors: [], message: 'We need A+ donors this week' })).rejects.toThrow('cannot do this');
  });

  it('shows the demo bank its own eight empty groups', async () => {
    await asBank();
    const o = await repo.bankOverview();
    expect(o.bank.id).toBe('BB-CGH');
    expect(o.stock).toHaveLength(8);
    expect(o.stock.every((r) => r.units === 0 && r.lowThreshold === 5)).toBe(true);
    expect(stockStatus(o.stock[0])).toBe('Empty');
  });
});

describe('stock', () => {
  it('sets counts, logs only real changes and rejects bad numbers', async () => {
    await asBank();
    await repo.bankSetStock('A+', 12, 'Morning count');
    await repo.bankSetStock('A+', 12, 'again');
    await repo.bankSetStock('O-', 2);
    await repo.bankSetThreshold('O-', 4);
    const o = await repo.bankOverview();
    expect(o.stock.find((r) => r.group === 'A+')?.units).toBe(12);
    expect(stockStatus(o.stock.find((r) => r.group === 'O-')!)).toBe('Low');
    expect((await repo.bankStockHistory('A+')).map((l) => l.reason)).toEqual(['Morning count']);
    await expect(repo.bankSetStock('A+', -1)).rejects.toThrow('whole number');
    await expect(repo.bankSetStock('Z+' as 'A+', 1)).rejects.toThrow('blood group');
  });

  it('keeps each bank to its own numbers', async () => {
    await asBank();
    await repo.bankSetStock('A+', 9);
    await auth.signOut();
    await auth.signIn(DEMO_ADMIN.email, DEMO_ADMIN.password);
    const other = (await repo.adminBanks()).find((b) => b.id !== 'BB-CGH')!;
    await auth.signOut();
    const r = await auth.signUp({ role: 'recipient', email: 'staff@example.com', password: 'secret123', fullName: 'Sam Staff' });
    if (r.status !== 'signed-in') throw new Error('expected sign-in');
    await auth.signOut();
    await auth.signIn(DEMO_ADMIN.email, DEMO_ADMIN.password);
    await repo.adminSetBankStaff(r.profile.id, other.id, 'Staff of the second bank');
    expect((await repo.adminBankStaff()).some((s) => s.userId === r.profile.id && s.bankId === other.id)).toBe(true);
    await auth.signOut();
    await auth.signIn('staff@example.com', 'secret123');
    expect((await repo.bankOverview()).stock.find((x) => x.group === 'A+')?.units).toBe(0);
    expect((await repo.bankPartners()).some((b) => b.id === 'BB-CGH')).toBe(true);
    expect((await repo.bankPartners()).some((b) => b.id === other.id)).toBe(false);
  });
});

describe('donations', () => {
  it('records a registered donor, restarts their rest period and thanks them', async () => {
    const { user, code } = await signedUpDonor();
    await asBank();
    await expect(repo.bankRecordDonation({ donorCode: code, group: 'O-', units: 1 })).rejects.toThrow('different blood group');
    await repo.bankRecordDonation({ donorCode: code, group: 'A+', units: 1 });
    await repo.bankRecordDonation({ donorCode: '', group: 'A+', units: 1 });
    await expect(repo.bankRecordDonation({ donorCode: code, group: 'A+', units: 1 })).rejects.toThrow('90 days');
    expect((await repo.bankOverview()).stock.find((r) => r.group === 'A+')?.units).toBe(2);
    expect((await repo.bankDonations()).map((d) => d.donorCode)).toEqual([null, code]);
    await auth.signOut();
    repo.setUser(user);
    const inbox = await repo.myNotifications();
    expect(inbox.some((n) => n.kind === 'donation')).toBe(true);
    expect((await repo.donorProfile())!.daysSinceDonation).toBe(0);
  });
});

describe('campaigns and notifications', () => {
  it('notifies eligible donors of the group once, never twice within 14 days', async () => {
    const { user } = await signedUpDonor();
    await asBank();
    await expect(repo.bankCreateCampaign({ group: 'A+', sectors: [], message: 'short' })).rejects.toThrow('10 to 300');
    await expect(repo.bankCreateCampaign({ group: 'A+', sectors: ['NOWHERE'], message: 'We need A+ donors this week' })).rejects.toThrow('sector');
    const first = await repo.bankCreateCampaign({ group: 'A+', sectors: ['G-8'], message: 'We need A+ donors this week' });
    expect(first.audience).toBe(1);
    expect(first.eligible).toBeGreaterThanOrEqual(1);
    const again = await repo.bankCreateCampaign({ group: 'A+', sectors: ['G-8'], message: 'Second reminder for A+ donors' });
    expect(again.audience).toBe(0);
    now += 15 * 86_400_000;
    const later = await repo.bankCreateCampaign({ group: 'A+', sectors: ['G-8'], message: 'Third reminder for A+ donors' });
    expect(later.audience).toBe(1);
    expect(await repo.bankCampaigns()).toHaveLength(3);
    await auth.signOut();
    repo.setUser(user);
    const inbox = await repo.myNotifications();
    expect(inbox.filter((n) => n.kind === 'campaign')).toHaveLength(2);
    expect(inbox[0].read).toBe(false);
    await repo.markNotificationsRead(inbox[0].id);
    expect((await repo.myNotifications())[0].read).toBe(true);
    await repo.markNotificationsRead();
    expect((await repo.myNotifications()).every((n) => n.read)).toBe(true);
  });

  it('limits a bank to five campaigns a day', async () => {
    await asBank();
    for (let i = 0; i < 5; i += 1) await repo.bankCreateCampaign({ group: 'AB-', sectors: [], message: `Campaign number ${i} for AB- donors` });
    await expect(repo.bankCreateCampaign({ group: 'AB-', sectors: [], message: 'One campaign too many today' })).rejects.toThrow('5 campaigns');
  });

  it('tells a donor when they are asked and a seeker when a donor accepts', async () => {
    const { user, code } = await signedUpDonor();
    const r = await auth.signUp({ role: 'recipient', email: 'r@example.com', password: 'secret123', fullName: 'Rae Recipient' });
    if (r.status !== 'signed-in') throw new Error('expected sign-in');
    const patient = await repo.savePatient({ fullName: 'Pat Ient', mrNumber: 'CGH-555', hospitalId: 'H-CGH', bloodGroup: 'A+', birthYear: 1980 });
    const file = new Blob(['rx'], { type: 'application/pdf' });
    const { id } = await repo.submitRequest({
      patientId: patient.id, file, units: 1, urgency: 'Urgent',
      prescription: {
        doctorName: 'Dr. Sana Malik', pmdcNumber: '10234-P', hospitalId: 'H-CGH', issuedOn: new Date(now).toISOString().slice(0, 10),
        bloodGroup: 'A+', unitsPrescribed: 1, diagnosis: '',
        document: { name: 'rx.pdf', type: 'application/pdf', size: file.size, hash: await hashFile(file) },
      },
    });
    const pool = await repo.getPool('G-8');
    const donor = pool.donors.find((d) => d.code === code)!;
    await repo.recordRound({
      requestId: id, round: 1,
      donors: [{ donorId: donor.code, rank: 1, p: 0.5, cost: 0.5 }],
      audit: { algorithm: 'test', engineVersion: 't', poolHash: 'h', poolSize: 1, eligibleSize: 1, frontSize: 1, evaluated: 1, shortlisted: false, objectives: null },
    } as never);
    await auth.signOut();
    repo.setUser(user);
    expect((await repo.myNotifications()).some((n) => n.kind === 'request')).toBe(true);
    const offer = (await repo.donorOffers())[0];
    await repo.respond(offer.id, 'Accepted');
    repo.setUser(r.profile.id);
    expect((await repo.myNotifications()).some((n) => n.kind === 'accepted')).toBe(true);
  });
});
