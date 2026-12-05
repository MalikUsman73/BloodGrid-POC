import type { Hono } from 'hono';
import type { AppEnv } from '../app';
import type { ReviewOutcome } from '../../../src/data/types';
import { HttpFailure } from '../errors';
import { jsonBody, str } from '../http';

/** Review cases, for reviewers and administrators. The database refuses anyone else. */
export function reviewRoutes(app: Hono<AppEnv>) {
  app.get('/review/cases', async (c) => c.json(await c.var.repo.listReviewCases()));
  app.get('/review/cases/:id', async (c) => c.json(await c.var.repo.getReviewCase(c.req.param('id'))));
  app.post('/review/cases/:id/decision', async (c) => {
    const { outcome, note } = await jsonBody<{ outcome: unknown; note: unknown }>(c);
    if (outcome !== 'Clear' && outcome !== 'Refuse' && outcome !== 'Fraud') throw new HttpFailure(400, 'bad_request', '"outcome" must be Clear, Refuse or Fraud.');
    await c.var.repo.decideReview(c.req.param('id'), outcome as ReviewOutcome, str(note, 'note'));
    return c.json(null);
  });
}
