import { beforeEach, describe, expect, it } from 'vitest';
import { LocalAuth } from '../src/auth/localAuth';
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

let now = Date.parse('2026-12-04T10:00:00Z');
let repo: LocalRepository;
let auth: LocalAuth;
beforeEach(() => {
  now = Date.parse('2026-12-04T10:00:00Z');
  repo = new LocalRepository(() => now);
  auth = new LocalAuth(repo, new MemoryStorage());
});

/** A donor with an account, a seeker, and an accepted offer between them. */
async function acceptedOffer() {
  const d = await auth.signUp({ role: 'donor', email: 'd@example.com', password: 'secret123', fullName: 'Dana Donor', donor: { bloodGroup: 'A+', sector: 'G-8' } });
  if (d.status !== 'signed-in') throw new Error('expected sign-in');
  const code = (await repo.donorProfile())!.code;
  await auth.signOut();
  const r = await auth.signUp({ role: 'recipient', email: 'r@example.com', password: 'secret123', fullName: 'Rae Recipient' });
  if (r.status !== 'signed-in') throw new Error('expected sign-in');
  const patient = await repo.savePatient({ fullName: 'Pat Ient', mrNumber: 'CGH-909', hospitalId: 'H-CGH', bloodGroup: 'A+', birthYear: 1980 });
  const file = new Blob(['rx messaging'], { type: 'application/pdf' });
  const { id } = await repo.submitRequest({
    patientId: patient.id, file, units: 1, urgency: 'Urgent',
    prescription: {
      doctorName: 'Dr. Sana Malik', pmdcNumber: '10234-P', hospitalId: 'H-CGH', issuedOn: new Date(now).toISOString().slice(0, 10),
      bloodGroup: 'A+', unitsPrescribed: 1, diagnosis: '',
      document: { name: 'rx.pdf', type: 'application/pdf', size: file.size, hash: await hashFile(file) },
    },
  });
  const donor = (await repo.getPool('G-8')).donors.find((x) => x.code === code)!;
  await repo.recordRound({
    requestId: id, round: 1, donors: [{ donorId: donor.code, rank: 1, p: 0.5, cost: 0.5 }],
    audit: { algorithm: 'test', engineVersion: 't', poolHash: 'h', poolSize: 1, eligibleSize: 1, frontSize: 1, evaluated: 1, shortlisted: false, objectives: null },
  } as never);
  const seeker = r.profile.id;
  repo.setUser(d.profile.id);
  const offer = (await repo.donorOffers())[0];
  await repo.respond(offer.id, 'Accepted');
  return { offerId: offer.id, donorUser: d.profile.id, seekerUser: seeker, requestId: id };
}

describe('messaging', () => {
  it('lets the donor and the seeker talk, with first names only', async () => {
    const { offerId, donorUser, seekerUser } = await acceptedOffer();
    repo.setUser(donorUser);
    await repo.sendMessage(offerId, 'I can come at 4 pm.');
    expect((await repo.myConversations())[0]).toMatchObject({ otherName: 'Rae', open: true, lastMessage: 'I can come at 4 pm.', lastMine: true });
    repo.setUser(seekerUser);
    expect((await repo.myConversations())[0]).toMatchObject({ otherName: 'Dana', lastMine: false });
    const seen = await repo.listMessages(offerId);
    expect(seen).toEqual([expect.objectContaining({ body: 'I can come at 4 pm.', mine: false })]);
    await repo.sendMessage(offerId, 'Thank you, see you then.');
    expect((await repo.listMessages(offerId)).map((m) => m.mine)).toEqual([false, true]);
    expect((await repo.myNotifications()).some((n) => n.kind === 'message')).toBe(true);
    repo.setUser(donorUser);
    expect((await repo.myNotifications()).some((n) => n.kind === 'message' && n.link === `/donor/messages/${offerId}`)).toBe(true);
  });

  it('keeps everyone else out', async () => {
    const { offerId } = await acceptedOffer();
    const o = await auth.signUp({ role: 'recipient', email: 'o@example.com', password: 'secret123', fullName: 'Other Person' });
    if (o.status !== 'signed-in') throw new Error('expected sign-in');
    await expect(repo.listMessages(offerId)).rejects.toThrow('cannot do this');
    await expect(repo.sendMessage(offerId, 'let me in')).rejects.toThrow('cannot do this');
    expect(await repo.myConversations()).toEqual([]);
    await auth.signOut();
    await expect(repo.listMessages(offerId)).rejects.toThrow('Sign in');
  });

  it('refuses empty and long messages and a flood', async () => {
    const { offerId, donorUser } = await acceptedOffer();
    repo.setUser(donorUser);
    await expect(repo.sendMessage(offerId, '   ')).rejects.toThrow('1 to 500');
    await expect(repo.sendMessage(offerId, 'x'.repeat(501))).rejects.toThrow('1 to 500');
    for (let i = 0; i < 30; i += 1) await repo.sendMessage(offerId, `message ${i}`);
    await expect(repo.sendMessage(offerId, 'one too many')).rejects.toThrow('too fast');
    now += 61 * 60_000;
    await repo.sendMessage(offerId, 'an hour later');
  });

  it('ends when the seeker cancels the request', async () => {
    const { offerId, donorUser, seekerUser, requestId } = await acceptedOffer();
    repo.setUser(seekerUser);
    await repo.cancelRequest(requestId);
    repo.setUser(donorUser);
    await expect(repo.sendMessage(offerId, 'still there?')).rejects.toThrow('cannot do this');
    expect(await repo.myConversations()).toEqual([]);
  });
});
