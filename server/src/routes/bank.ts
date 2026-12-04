import type { Hono } from 'hono';
import type { AppEnv } from '../app';
import type { BloodGroup } from '../../../src/engine';
import { HttpFailure } from '../errors';
import { jsonBody, str } from '../http';

const num = (v: unknown, name: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new HttpFailure(400, 'bad_request', `"${name}" must be a number.`);
  return v;
};

const group = (v: string): BloodGroup => v as BloodGroup;

/** Blood bank staff: their own bank's stock, donations and campaigns. The database ties every call to the caller's bank. */
export function bankRoutes(app: Hono<AppEnv>) {
  app.get('/bank/overview', async (c) => c.json(await c.var.repo.bankOverview()));
  app.get('/bank/stock-history', async (c) => c.json(await c.var.repo.bankStockHistory(c.req.query('group') ? group(c.req.query('group') as string) : undefined)));
  app.put('/bank/stock/:group', async (c) => {
    const { units, reason } = await jsonBody<{ units: unknown; reason?: unknown }>(c);
    await c.var.repo.bankSetStock(group(c.req.param('group')), num(units, 'units'), reason === undefined ? '' : str(reason, 'reason'));
    return c.json(null);
  });
  app.put('/bank/threshold/:group', async (c) => {
    const { threshold } = await jsonBody<{ threshold: unknown }>(c);
    await c.var.repo.bankSetThreshold(group(c.req.param('group')), num(threshold, 'threshold'));
    return c.json(null);
  });
  app.get('/bank/donations', async (c) => c.json(await c.var.repo.bankDonations()));
  app.post('/bank/donations', async (c) => {
    const b = await jsonBody<{ donorCode: unknown; group: unknown; units: unknown }>(c);
    await c.var.repo.bankRecordDonation({ donorCode: str(b.donorCode ?? '', 'donorCode'), group: group(str(b.group, 'group')), units: num(b.units, 'units') });
    return c.json(null);
  });
  app.get('/bank/campaigns', async (c) => c.json(await c.var.repo.bankCampaigns()));
  app.post('/bank/campaigns', async (c) => {
    const b = await jsonBody<{ group: unknown; sectors: unknown; message: unknown }>(c);
    if (!Array.isArray(b.sectors) || b.sectors.some((x) => typeof x !== 'string')) throw new HttpFailure(400, 'bad_request', '"sectors" must be a list of text.');
    return c.json(await c.var.repo.bankCreateCampaign({ group: group(str(b.group, 'group')), sectors: b.sectors as string[], message: str(b.message, 'message') }));
  });
  app.get('/bank/partners', async (c) => c.json(await c.var.repo.bankPartners()));

  app.get('/conversations', async (c) => c.json(await c.var.repo.myConversations()));
  app.get('/conversations/:id/messages', async (c) => c.json(await c.var.repo.listMessages(c.req.param('id'))));
  app.post('/conversations/:id/messages', async (c) => {
    const { body } = await jsonBody<{ body: unknown }>(c);
    await c.var.repo.sendMessage(c.req.param('id'), str(body, 'body'));
    return c.json(null);
  });

  app.get('/account/export', async (c) => c.json(await c.var.repo.exportMyData()));
  app.post('/account/close', async (c) => {
    const { confirm } = await jsonBody<{ confirm: unknown }>(c);
    if (confirm !== 'CLOSE') throw new HttpFailure(400, 'bad_request', 'Type CLOSE to confirm.');
    await c.var.repo.closeMyAccount();
    return c.json(null);
  });

  app.get('/notifications', async (c) => c.json(await c.var.repo.myNotifications()));
  app.post('/notifications/read', async (c) => {
    const { id } = await jsonBody<{ id?: unknown }>(c);
    await c.var.repo.markNotificationsRead(typeof id === 'string' ? id : undefined);
    return c.json(null);
  });
}
