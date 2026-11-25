import type { Hono } from 'hono';
import type { AppEnv } from '../app';
import { bool, jsonBody } from '../http';

/** Donor side: the donor's own record, their offers, and the availability switch. */
export function donorRoutes(app: Hono<AppEnv>) {
  app.get('/donor/profile', async (c) => c.json(await c.var.repo.donorProfile()));
  app.get('/donor/offers', async (c) => c.json(await c.var.repo.donorOffers()));
  app.put('/donor/availability', async (c) => {
    const { available } = await jsonBody<{ available: unknown }>(c);
    await c.var.repo.setAvailability(bool(available, 'available'));
    return c.json(null);
  });
}
