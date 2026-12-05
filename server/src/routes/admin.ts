import type { Hono } from 'hono';
import type { AppEnv } from '../app';
import type { BankInput, StaffRole } from '../../../src/data/types';
import { bool, jsonBody, str } from '../http';

/** The admin portal's data. Every route needs an admin account; the database enforces it, not this file. */
export function adminRoutes(app: Hono<AppEnv>) {
  const get = (path: string, read: (r: AppEnv["Variables"]["repo"]) => Promise<object>) =>
    app.get(`/admin/${path}`, async (c) => c.json(await read(c.var.repo)));
  get('overview', (r) => r.adminOverview());
  get('users', (r) => r.adminUsers());
  get('requests', (r) => r.adminRequests());
  get('donors', (r) => r.adminDonors());
  get('reports', (r) => r.adminReports());
  get('match-audit', (r) => r.adminMatchAudit());
  get('actions', (r) => r.adminActions());
  get('banks', (r) => r.adminBanks());
  get('bank-staff', (r) => r.adminBankStaff());

  app.post('/admin/users/:id/role', async (c) => {
    const { role, note } = await jsonBody<{ role: unknown; note: unknown }>(c);
    await c.var.repo.adminSetRole(c.req.param('id'), str(role, 'role') as StaffRole, str(note, 'note'));
    return c.json(null);
  });
  app.post('/admin/users/:id/flag', async (c) => {
    const { flagged, note } = await jsonBody<{ flagged: unknown; note: unknown }>(c);
    await c.var.repo.adminSetFlagged(c.req.param('id'), bool(flagged, 'flagged'), str(note, 'note'));
    return c.json(null);
  });
  app.post('/admin/users/:id/suspend', async (c) => {
    const { suspended, note } = await jsonBody<{ suspended: unknown; note: unknown }>(c);
    await c.var.repo.adminSetSuspended(c.req.param('id'), bool(suspended, 'suspended'), str(note, 'note'));
    return c.json(null);
  });
  app.post('/admin/users/:id/bank', async (c) => {
    const { bankId, note } = await jsonBody<{ bankId: unknown; note: unknown }>(c);
    await c.var.repo.adminSetBankStaff(c.req.param('id'), str(bankId, 'bankId'), str(note, 'note'));
    return c.json(null);
  });
  app.post('/admin/requests/:id/cancel', async (c) => {
    const { note } = await jsonBody<{ note: unknown }>(c);
    await c.var.repo.adminCancelRequest(c.req.param('id'), str(note, 'note'));
    return c.json(null);
  });
  app.put('/admin/donors/:id/availability', async (c) => {
    const { available, note } = await jsonBody<{ available: unknown; note: unknown }>(c);
    await c.var.repo.adminSetDonorAvailable(c.req.param('id'), bool(available, 'available'), str(note, 'note'));
    return c.json(null);
  });
  app.put('/admin/banks', async (c) => c.json({ id: await c.var.repo.adminSaveBank(await jsonBody<BankInput>(c)) }));
}
