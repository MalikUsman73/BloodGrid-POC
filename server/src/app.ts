import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { Repository } from '../../src/data/types';
import { HttpFailure, toApiError } from './errors';
import { adminRoutes } from './routes/admin';
import { bankRoutes } from './routes/bank';
import { donorRoutes } from './routes/donor';
import { requestRoutes } from './routes/requests';
import { reviewRoutes } from './routes/review';

export interface AppEnv {
  Variables: { repo: Repository; userId: string };
}

/** What the app needs from the outside world. The real ones talk to Supabase; tests pass fakes. */
export interface Deps {
  /** Checks a bearer token and says who it belongs to. Throws if it is not valid. */
  authenticate(token: string): Promise<{ userId: string }>;
  /** A repository that acts as that user, so the database's own rules still apply. */
  repoFor(token: string, userId: string): Repository;
  corsOrigins: string[];
}

export function createApp(deps: Deps) {
  const app = new Hono<AppEnv>();

  app.use('*', cors({ origin: deps.corsOrigins, allowHeaders: ['Authorization', 'Content-Type'], allowMethods: ['GET', 'POST', 'PUT', 'OPTIONS'], maxAge: 600 }));
  app.onError((err, c) => {
    const { status, body } = toApiError(err);
    if (status === 500) console.error(err);
    return c.json(body, status);
  });
  app.notFound((c) => c.json({ error: { code: 'bad_request', message: 'No such endpoint.' } }, 404));

  app.get('/health', (c) => c.json({ status: 'ok', service: 'bloodgrid-api' }));

  const v1 = new Hono<AppEnv>();
  v1.use('*', async (c, next) => {
    const header = c.req.header('Authorization') ?? '';
    const token = /^Bearer (.+)$/.exec(header)?.[1];
    if (!token) throw new HttpFailure(401, 'unauthorized', 'Sign in to continue.');
    let userId: string;
    try {
      ({ userId } = await deps.authenticate(token));
    } catch {
      throw new HttpFailure(401, 'unauthorized', 'Sign in again to continue.');
    }
    c.set('userId', userId);
    c.set('repo', deps.repoFor(token, userId));
    await next();
  });
  requestRoutes(v1);
  donorRoutes(v1);
  reviewRoutes(v1);
  adminRoutes(v1);
  bankRoutes(v1);
  app.route('/v1', v1);
  return app;
}
