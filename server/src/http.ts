import type { Context } from 'hono';
import { HttpFailure } from './errors';

/** Reads a JSON object body, or answers 400. Field-level rules are the repository's job. */
export async function jsonBody<T extends object>(c: Context): Promise<T> {
  let value: unknown;
  try {
    value = await c.req.json();
  } catch {
    throw new HttpFailure(400, 'bad_request', 'The request body must be JSON.');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new HttpFailure(400, 'bad_request', 'The request body must be a JSON object.');
  return value as T;
}

export const str = (v: unknown, name: string): string => {
  if (typeof v !== 'string') throw new HttpFailure(400, 'bad_request', `"${name}" must be text.`);
  return v;
};

export const bool = (v: unknown, name: string): boolean => {
  if (typeof v !== 'boolean') throw new HttpFailure(400, 'bad_request', `"${name}" must be true or false.`);
  return v;
};
