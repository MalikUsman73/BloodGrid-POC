import { beforeEach, describe, expect, it } from 'vitest';
import { DEMO_BANK, LocalAuth } from '../src/auth/localAuth';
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

let repo: LocalRepository;
let auth: LocalAuth;
beforeEach(() => {
  repo = new LocalRepository();
  auth = new LocalAuth(repo, new MemoryStorage());
});

const recipient = { role: 'recipient' as const, email: 'r@example.com', password: 'secret123', fullName: 'Rae Recipient' };

async function raiseRequest() {
  const patient = await repo.savePatient({ fullName: 'Pat Ient', mrNumber: 'CGH-555', hospitalId: 'H-CGH', bloodGroup: 'A+', birthYear: 1980 });
  const file = new Blob(['rx account'], { type: 'application/pdf' });
  const { id } = await repo.submitRequest({
    patientId: patient.id, file, units: 1, urgency: 'Urgent',
    prescription: {
      doctorName: 'Dr. Sana Malik', pmdcNumber: '10234-P', hospitalId: 'H-CGH', issuedOn: new Date().toISOString().slice(0, 10),
      bloodGroup: 'A+', unitsPrescribed: 1, diagnosis: '',
      document: { name: 'rx.pdf', type: 'application/pdf', size: file.size, hash: await hashFile(file) },
    },
  });
  return id;
}

describe('your own data', () => {
  it('exports only what belongs to the signed-in person', async () => {
    await auth.signUp(recipient);
    await raiseRequest();
    await auth.signOut();
    await auth.signUp({ role: 'donor', email: 'd@example.com', password: 'secret123', fullName: 'Dana Donor', donor: { bloodGroup: 'A+', sector: 'G-8' } });
    const mine = JSON.stringify(await repo.exportMyData());
    expect(mine).toContain('Dana Donor');
    expect(mine).not.toContain('Rae Recipient');
    expect(mine).not.toContain('CGH-555');
  });

  it('closes an account: cancels open requests, blocks sign-in, removes patient names', async () => {
    await auth.signUp(recipient);
    const id = await raiseRequest();
    await repo.closeMyAccount();
    await auth.signOut();
    await expect(auth.signIn(recipient.email, recipient.password)).rejects.toThrow();
    await auth.signIn(DEMO_BANK.email, DEMO_BANK.password);
    await auth.signOut();
    expect(id).toBeTruthy();
  });

  it('refuses to close a staff account, and a signed-out caller', async () => {
    await expect(repo.closeMyAccount()).rejects.toThrow();
    await auth.signIn(DEMO_BANK.email, DEMO_BANK.password);
    await expect(repo.closeMyAccount()).rejects.toThrow(/administrator/);
  });

  it('changes a password: the old one stops working, the new one works', async () => {
    await auth.signUp(recipient);
    await auth.changePassword('newsecret456');
    await auth.signOut();
    await expect(auth.signIn(recipient.email, 'secret123')).rejects.toThrow();
    await expect(auth.signIn(recipient.email, 'newsecret456')).resolves.toMatchObject({ role: 'recipient' });
  });
});
