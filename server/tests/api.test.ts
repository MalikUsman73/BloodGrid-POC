import { beforeEach, describe, expect, it } from 'vitest';
import { DEMO_ADMIN, LocalAuth } from '../../src/auth/localAuth';
import { LocalRepository } from '../../src/data/localRepository';
import { hashFile } from '../../src/workflow';
import { createApp } from '../src/app';
import { loadConfig } from '../src/config';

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
  // The real rules run in LocalRepository; only identity is faked: the token is "t-<user id>".
  app = createApp({
    corsOrigins: ['http://localhost:5173'],
    async authenticate(token) {
      if (!token.startsWith('t-')) throw new Error('bad token');
      return { userId: token.slice(2) };
    },
    repoFor(_token, userId) {
      repo.setUser(userId);
      return repo;
    },
  });
});

const call = (token: string | null, method: string, path: string, body?: unknown, init: RequestInit = {}) =>
  app.request(path, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    ...init,
  });

async function signUp(role: 'recipient' | 'donor', email: string) {
  const r = await auth.signUp({
    role, email, password: 'secret123', fullName: `${role} person`,
    ...(role === 'donor' ? { donor: { bloodGroup: 'A+' as const, sector: 'G-8' } } : {}),
  });
  if (r.status !== 'signed-in') throw new Error('expected sign-in');
  return `t-${r.profile.id}`;
}

describe('access', () => {
  it('answers health without a token', async () => {
    const r = await call(null, 'GET', '/health');
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ status: 'ok' });
  });

  it('refuses a missing or bad token', async () => {
    expect((await call(null, 'GET', '/v1/patients')).status).toBe(401);
    expect((await call('nonsense', 'GET', '/v1/patients')).status).toBe(401);
    expect((await call('Bearer x', 'GET', '/v1/admin/overview')).status).toBe(401);
  });

  it('keeps role rules: a recipient cannot reach admin or review routes', async () => {
    const t = await signUp('recipient', 'r@example.com');
    expect((await call(t, 'GET', '/v1/admin/overview')).status).toBe(403);
    expect((await call(t, 'GET', '/v1/admin/users')).status).toBe(403);
    expect((await call(t, 'GET', '/v1/review/cases')).status).toBe(403);
    expect((await call(t, 'PUT', '/v1/admin/banks', { name: 'Mine', sector: 'G-8', kind: 'Hospital', active: true })).status).toBe(403);
  });

  it('answers cross-origin checks only for configured origins', async () => {
    const ok = await app.request('/health', { headers: { Origin: 'http://localhost:5173' } });
    expect(ok.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    const other = await app.request('/health', { headers: { Origin: 'https://evil.example' } });
    expect(other.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('returns JSON 404s', async () => {
    const t = await signUp('recipient', 'r@example.com');
    const r = await call(t, 'GET', '/v1/nope');
    expect(r.status).toBe(404);
  });
});

describe('recipient flow over HTTP', () => {
  it('saves a patient, submits a request with a file, and lists it', async () => {
    const t = await signUp('recipient', 'r@example.com');
    const pr = await call(t, 'POST', '/v1/patients', { fullName: 'Pat Ient', mrNumber: 'CGH-1', hospitalId: 'H-CGH', bloodGroup: 'A+', birthYear: 1980 });
    expect(pr.status).toBe(200);
    const patient = (await pr.json()) as { id: string };

    const file = new File(['prescription'], 'rx.pdf', { type: 'application/pdf' });
    const meta = {
      patientId: patient.id, units: 1, urgency: 'Urgent',
      prescription: {
        doctorName: 'Dr. Sana Malik', pmdcNumber: '10234-P', hospitalId: 'H-CGH', issuedOn: new Date().toISOString().slice(0, 10),
        bloodGroup: 'A+', unitsPrescribed: 1, diagnosis: '', document: { name: 'rx.pdf', type: 'application/pdf', size: file.size, hash: await hashFile(file) },
      },
    };
    const form = new FormData();
    form.set('meta', JSON.stringify(meta));
    form.set('file', file);
    const sr = await call(t, 'POST', '/v1/requests', undefined, { body: form });
    expect(sr.status).toBe(200);
    const { id } = (await sr.json()) as { id: string };

    const list = (await (await call(t, 'GET', '/v1/requests')).json()) as { id: string }[];
    expect(list.map((r) => r.id)).toEqual([id]);
    const detail = (await (await call(t, 'GET', `/v1/requests/${id}`)).json()) as { prescription: { doctorName: string } };
    expect(detail.prescription.doctorName).toBe('Dr. Sana Malik');

    // The same file again is a repeat, and comes back as a structured refusal.
    const patient2 = (await (await call(t, 'POST', '/v1/patients', { fullName: 'Other P', mrNumber: 'CGH-2', hospitalId: 'H-CGH', bloodGroup: 'A+', birthYear: 1981 })).json()) as { id: string };
    const again = new FormData();
    again.set('meta', JSON.stringify({ ...meta, patientId: patient2.id }));
    again.set('file', file);
    const refused = await call(t, 'POST', '/v1/requests', undefined, { body: again });
    expect(refused.status).toBe(422);
    const body = (await refused.json()) as { error: { code: string; flags: { code: string }[] } };
    expect(body.error.code).toBe('refused');
    expect(body.error.flags.some((f) => f.code === 'document-reused')).toBe(true);
  });

  it('rejects an upload that does not match its described hash', async () => {
    const t = await signUp('recipient', 'r@example.com');
    const patient = (await (await call(t, 'POST', '/v1/patients', { fullName: 'Pat Ient', mrNumber: 'CGH-1', hospitalId: 'H-CGH', bloodGroup: 'A+', birthYear: 1980 })).json()) as { id: string };
    const form = new FormData();
    form.set('meta', JSON.stringify({ patientId: patient.id, units: 1, urgency: 'Urgent', prescription: { document: { name: 'rx.pdf', type: 'application/pdf', size: 3, hash: 'a'.repeat(64) } } }));
    form.set('file', new File(['abc'], 'rx.pdf', { type: 'application/pdf' }));
    const r = await call(t, 'POST', '/v1/requests', undefined, { body: form });
    expect(r.status).toBe(400);
  });

  it('answers a malformed body with 400, not 500', async () => {
    const t = await signUp('recipient', 'r@example.com');
    const r = await app.request('/v1/patients', { method: 'POST', headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' }, body: '{not json' });
    expect(r.status).toBe(400);
    const bad = await call(t, 'POST', '/v1/offers/x/respond', { state: 'Maybe' });
    expect(bad.status).toBe(400);
  });
});

describe('donor and admin over HTTP', () => {
  it('lets a donor read their profile and switch availability', async () => {
    const t = await signUp('donor', 'd@example.com');
    const p = (await (await call(t, 'GET', '/v1/donor/profile')).json()) as { available: boolean };
    expect(p.available).toBe(true);
    expect((await call(t, 'PUT', '/v1/donor/availability', { available: false })).status).toBe(200);
    const after = (await (await call(t, 'GET', '/v1/donor/profile')).json()) as { available: boolean };
    expect(after.available).toBe(false);
    expect((await call(t, 'PUT', '/v1/donor/availability', { available: 'no' })).status).toBe(400);
  });

  it('lets an administrator read and write, with notes required', async () => {
    const recipient = await signUp('recipient', 'r@example.com');
    await auth.signOut();
    const a = await auth.signIn(DEMO_ADMIN.email, DEMO_ADMIN.password);
    const t = `t-${a.id}`;
    const overview = (await (await call(t, 'GET', '/v1/admin/overview')).json()) as { users: { total: number } };
    expect(overview.users.total).toBeGreaterThanOrEqual(3);
    const users = (await (await call(t, 'GET', '/v1/admin/users')).json()) as { id: string; email: string }[];
    const target = users.find((u) => u.email === 'r@example.com')!;
    expect(target.id).toBe(recipient.slice(2));
    const noNote = await call(t, 'POST', `/v1/admin/users/${target.id}/flag`, { flagged: true, note: 'x' });
    expect(noNote.status).toBe(400);
    expect((await call(t, 'POST', `/v1/admin/users/${target.id}/flag`, { flagged: true, note: 'Repeated payment demands' })).status).toBe(200);
    const bank = await call(t, 'PUT', '/v1/admin/banks', { name: 'Lakeside Blood Bank', sector: 'G-7', kind: 'Non-profit', active: true });
    expect(bank.status).toBe(200);
    const actions = (await (await call(t, 'GET', '/v1/admin/actions')).json()) as { action: string }[];
    expect(actions.map((x) => x.action)).toEqual(['add-bank', 'flag']);
    const banks = (await (await call(recipient, 'GET', '/v1/banks')).json()) as { name: string }[];
    expect(banks.some((b) => b.name === 'Lakeside Blood Bank')).toBe(true);
  });
});

describe('config', () => {
  it('names every missing setting', () => {
    expect(() => loadConfig({})).toThrow(/SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY/);
    expect(() => loadConfig({ SUPABASE_URL: 'u', SUPABASE_PUBLISHABLE_KEY: 'k', PORT: 'abc' })).toThrow(/PORT/);
    expect(loadConfig({ SUPABASE_URL: 'u', SUPABASE_PUBLISHABLE_KEY: 'k', CORS_ORIGINS: 'http://a.test, http://b.test' })).toMatchObject({
      port: 8787, corsOrigins: ['http://a.test', 'http://b.test'],
    });
  });
});

describe('blood bank and notification routes', () => {
  const bankToken = async () => {
    const r = await auth.signIn('bank@bloodgrid.demo', 'BankDemo1!');
    return `t-${r.id}`;
  };

  it('keeps bank routes to assigned bank staff', async () => {
    const t = await signUp('recipient', 'r@example.com');
    expect((await call(t, 'GET', '/v1/bank/overview')).status).toBe(403);
    expect((await call(t, 'PUT', '/v1/bank/stock/A%2B', { units: 5 })).status).toBe(403);
    expect((await call(null, 'GET', '/v1/bank/overview')).status).toBe(401);
  });

  it('sets stock, records a donation and sends a campaign', async () => {
    await signUp('donor', 'd@example.com');
    const t = await bankToken();
    expect((await call(t, 'PUT', '/v1/bank/stock/A%2B', { units: 7, reason: 'Count' })).status).toBe(200);
    expect((await call(t, 'PUT', '/v1/bank/threshold/A%2B', { threshold: 3 })).status).toBe(200);
    const o = (await (await call(t, 'GET', '/v1/bank/overview')).json()) as { stock: { group: string; units: number; lowThreshold: number }[] };
    expect(o.stock.find((r) => r.group === 'A+')).toMatchObject({ units: 7, lowThreshold: 3 });
    expect((await call(t, 'POST', '/v1/bank/donations', { donorCode: '', group: 'A+', units: 1 })).status).toBe(200);
    const donations = (await (await call(t, 'GET', '/v1/bank/donations')).json()) as unknown[];
    expect(donations).toHaveLength(1);
    const camp = await call(t, 'POST', '/v1/bank/campaigns', { group: 'A+', sectors: ['G-8'], message: 'We need A+ donors this week' });
    expect(camp.status).toBe(200);
    expect(await camp.json()).toMatchObject({ audience: 1 });
    expect(((await (await call(t, 'GET', '/v1/bank/campaigns')).json()) as unknown[]).length).toBe(1);
    expect(((await (await call(t, 'GET', '/v1/bank/partners')).json()) as unknown[]).length).toBeGreaterThan(0);
  });

  it('rejects malformed bodies and out-of-range numbers with a message', async () => {
    const t = await bankToken();
    expect((await call(t, 'PUT', '/v1/bank/stock/A%2B', { units: 'lots' })).status).toBe(400);
    const bad = await call(t, 'PUT', '/v1/bank/stock/A%2B', { units: -4 });
    expect(bad.status).toBeGreaterThanOrEqual(400);
    expect(await bad.json()).toMatchObject({ error: { message: expect.stringContaining('whole number') } });
    expect((await call(t, 'POST', '/v1/bank/campaigns', { group: 'A+', sectors: 'G-8', message: 'We need A+ donors' })).status).toBe(400);
  });

  it('lists and clears a donor\'s notifications', async () => {
    const d = await signUp('donor', 'd@example.com');
    const t = await bankToken();
    await call(t, 'POST', '/v1/bank/campaigns', { group: 'A+', sectors: [], message: 'We need A+ donors this week' });
    const list = (await (await call(d, 'GET', '/v1/notifications')).json()) as { id: string; read: boolean }[];
    expect(list).toHaveLength(1);
    expect(list[0].read).toBe(false);
    expect((await call(d, 'POST', '/v1/notifications/read', { id: list[0].id })).status).toBe(200);
    const after = (await (await call(d, 'GET', '/v1/notifications')).json()) as { read: boolean }[];
    expect(after[0].read).toBe(true);
  });
});

describe('your own data', () => {
  it('exports data for the caller and refuses a close without the word CLOSE', async () => {
    const t = await signUp('donor', 'd@example.com');
    const exported = await call(t, 'GET', '/v1/account/export');
    expect(exported.status).toBe(200);
    expect(JSON.stringify(await exported.json())).toContain('donor person');
    expect((await call(null, 'GET', '/v1/account/export')).status).toBe(401);
    expect((await call(t, 'POST', '/v1/account/close', { confirm: 'yes' })).status).toBe(400);
    expect((await call(t, 'POST', '/v1/account/close', {})).status).toBe(400);
  });

  it('closes the account when confirmed, and the account can no longer sign in', async () => {
    const t = await signUp('recipient', 'r@example.com');
    expect((await call(t, 'POST', '/v1/account/close', { confirm: 'CLOSE' })).status).toBe(200);
    await auth.signOut();
    await expect(auth.signIn('r@example.com', 'secret123')).rejects.toThrow();
  });
});

describe('hardening', () => {
  const limited = () =>
    createApp({
      corsOrigins: [],
      rateLimitPerMin: 3,
      async authenticate(token) {
        if (!token.startsWith('t-')) throw new Error('bad token');
        return { userId: token.slice(2) };
      },
      repoFor(_token, userId) {
        repo.setUser(userId);
        return repo;
      },
    });

  it('answers 429 with Retry-After once a caller passes the limit', async () => {
    const a = limited();
    const hit = () => a.request('/v1/notifications', { headers: { Authorization: 'Bearer t-nobody', 'x-forwarded-for': '10.0.0.1' } });
    for (let i = 0; i < 3; i += 1) expect((await hit()).status).not.toBe(429);
    const blocked = await hit();
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('retry-after')).toBeTruthy();
    expect(await blocked.json()).toMatchObject({ error: { code: 'rate_limited' } });
    // Another address and another user are counted separately.
    const other = await a.request('/v1/notifications', { headers: { Authorization: 'Bearer t-someone', 'x-forwarded-for': '10.0.0.2' } });
    expect(other.status).not.toBe(429);
  });

  it('sets security headers and refuses an oversized body', async () => {
    const r = await app.request('/health');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    const big = await app.request('/v1/patients', {
      method: 'POST',
      headers: { Authorization: 'Bearer t-x', 'Content-Type': 'application/json', 'Content-Length': String(20 * 1024 * 1024) },
      body: 'x'.repeat(100),
    });
    expect(big.status).toBe(413);
  });
});

describe('conversation routes', () => {
  it('answers 403 to someone who is not on the offer and 401 without a token', async () => {
    const t = await signUp('recipient', 'r@example.com');
    expect((await call(t, 'GET', '/v1/conversations/nope/messages')).status).toBe(403);
    expect((await call(t, 'POST', '/v1/conversations/nope/messages', { body: 'hello' })).status).toBe(403);
    expect(await (await call(t, 'GET', '/v1/conversations')).json()).toEqual([]);
    expect((await call(null, 'GET', '/v1/conversations')).status).toBe(401);
    expect((await call(t, 'POST', '/v1/conversations/nope/messages', { body: 42 })).status).toBe(400);
  });
});
