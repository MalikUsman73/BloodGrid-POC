import type { Hono } from 'hono';
import type { AppEnv } from '../app';
import type { NewRequestInput, ReportKind } from '../../../src/data/types';
import { runRound } from '../../../src/state/rounds';
import { hashFile, type PatientInput } from '../../../src/workflow';
import { HttpFailure } from '../errors';
import { jsonBody, str } from '../http';

/** Recipient side: patients, requests, matching rounds, reports and the shared blood bank list. */
export function requestRoutes(app: Hono<AppEnv>) {
  app.get('/pool', async (c) => c.json(await c.var.repo.getPool(c.req.query('sector') ?? '')));

  app.get('/banks', async (c) => c.json(await c.var.repo.listBanks()));

  app.get('/patients', async (c) => c.json(await c.var.repo.listPatients()));
  app.post('/patients', async (c) => c.json(await c.var.repo.savePatient(await jsonBody<PatientInput>(c))));

  app.get('/requests', async (c) => c.json(await c.var.repo.listRequests()));
  app.get('/requests/:id', async (c) => {
    const detail = await c.var.repo.getRequest(c.req.param('id'));
    if (!detail) throw new HttpFailure(400, 'bad_request', 'Request not found.');
    return c.json(detail);
  });

  // multipart: `meta` is the request as JSON, `file` the prescription.
  app.post('/requests', async (c) => {
    const form = await c.req.parseBody();
    const meta = typeof form.meta === 'string' ? safeJson(form.meta) : null;
    if (!meta) throw new HttpFailure(400, 'bad_request', 'Send the request as a "meta" JSON field and the prescription as "file".');
    const file = form.file instanceof File ? form.file : null;
    const claimed = (meta as Pick<NewRequestInput, 'prescription'>).prescription?.document?.hash;
    // The file that arrived must be the file the form described.
    if (file && claimed && (await hashFile(file)) !== claimed) throw new HttpFailure(400, 'bad_request', 'The uploaded file does not match the details sent with it.');
    return c.json(await c.var.repo.submitRequest({ ...(meta as Omit<NewRequestInput, 'file'>), file }));
  });

  app.post('/requests/:id/cancel', async (c) => c.json(await c.var.repo.cancelRequest(c.req.param('id')) ?? null));
  app.post('/requests/:id/appeal', async (c) => {
    const { note } = await jsonBody<{ note: unknown }>(c);
    return c.json(await c.var.repo.appealRequest(c.req.param('id'), str(note, 'note')) ?? null);
  });
  // The server picks the donors. A client never sends a list of donors, so nobody can steer who is contacted.
  app.post('/requests/:id/match', async (c) => {
    const detail = await c.var.repo.getRequest(c.req.param('id'));
    if (!detail) throw new HttpFailure(400, 'bad_request', 'That request was not found.');
    return c.json(await runRound(c.var.repo, detail));
  });
  app.get('/requests/:id/prescription-url', async (c) => c.json({ url: await c.var.repo.prescriptionUrl(c.req.param('id')) }));

  // A donor's answer to an offer, and the seeker's confirmation of a donation. Both are about one request-donor row.
  app.post('/offers/:id/respond', async (c) => {
    const { state } = await jsonBody<{ state: unknown }>(c);
    if (state !== 'Accepted' && state !== 'Declined') throw new HttpFailure(400, 'bad_request', '"state" must be Accepted or Declined.');
    return c.json(await c.var.repo.respond(c.req.param('id'), state));
  });
  app.post('/offers/:id/confirm', async (c) => {
    const { outcome, thanks } = await jsonBody<{ outcome: unknown; thanks?: unknown }>(c);
    if (outcome !== 'Donated' && outcome !== 'No show') throw new HttpFailure(400, 'bad_request', '"outcome" must be Donated or No show.');
    return c.json(await c.var.repo.confirmDonation(c.req.param('id'), outcome, typeof thanks === 'string' ? thanks : undefined) ?? null);
  });

  app.post('/reset', async (c) => c.json(await c.var.repo.reset() ?? null));

  app.post('/reports', async (c) => {
    const b = await jsonBody<{ requestId: unknown; kind: unknown; note: unknown }>(c);
    await c.var.repo.reportRequest({ requestId: str(b.requestId, 'requestId'), kind: str(b.kind, 'kind') as ReportKind, note: str(b.note, 'note') });
    return c.json(null);
  });
  app.get('/reports/mine', async (c) => c.json(await c.var.repo.myReports()));

}

function safeJson(text: string): object | null {
  try {
    const v: unknown = JSON.parse(text);
    return typeof v === 'object' && v !== null ? v : null;
  } catch {
    return null;
  }
}
