import type { MiddlewareHandler } from 'hono';
import { HttpFailure } from './errors';

interface Options {
  /** Requests allowed per window per key. */
  max: number;
  windowMs?: number;
  /** Who the request counts against. */
  key: (c: Parameters<MiddlewareHandler>[0]) => string;
  now?: () => number;
}

/**
 * A fixed-window limiter held in memory. It protects one running instance, which is what a single
 * small container is; behind several instances each keeps its own count, so the real limit is
 * `max` times the instances. Old windows are dropped as new requests arrive.
 */
export function rateLimit({ max, windowMs = 60_000, key, now = Date.now }: Options): MiddlewareHandler {
  const hits = new Map<string, { start: number; count: number }>();
  return async (c, next) => {
    const t = now();
    if (hits.size > 5000) for (const [k, v] of hits) if (t - v.start >= windowMs) hits.delete(k);
    const k = key(c);
    const entry = hits.get(k);
    if (!entry || t - entry.start >= windowMs) {
      hits.set(k, { start: t, count: 1 });
    } else if (entry.count >= max) {
      c.header('Retry-After', String(Math.max(1, Math.ceil((entry.start + windowMs - t) / 1000))));
      throw new HttpFailure(429, 'rate_limited', 'Too many requests. Wait a minute and try again.');
    } else {
      entry.count += 1;
    }
    await next();
  };
}

/** The caller's address as the hosting platform reports it, for limits that apply before sign-in. */
export const clientAddress = (c: Parameters<MiddlewareHandler>[0]): string =>
  c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || c.req.header('x-real-ip') || 'unknown';
