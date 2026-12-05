import { DonorUnavailableError, RequestRefusedError, RequestRejectedError } from '../../src/data/types';

export interface ApiError {
  code: 'unauthorized' | 'forbidden' | 'donor_unavailable' | 'refused' | 'rejected' | 'bad_request' | 'rate_limited' | 'error' | 'internal';
  message: string;
  /** Present for `refused`: why the verification rules refused the request. */
  flags?: unknown;
  /** Present for `rejected`: field-level problems. */
  fields?: Record<string, string | undefined>;
}

/** Turns anything the repository throws into an HTTP status and a body the web app can rebuild an error from. */
export function toApiError(err: unknown): { status: 400 | 401 | 403 | 409 | 422 | 429 | 500; body: { error: ApiError } } {
  if (err instanceof DonorUnavailableError) return { status: 409, body: { error: { code: 'donor_unavailable', message: err.message } } };
  if (err instanceof RequestRefusedError) return { status: 422, body: { error: { code: 'refused', message: err.message, flags: err.flags } } };
  if (err instanceof RequestRejectedError) return { status: 422, body: { error: { code: 'rejected', message: err.message, fields: err.fields } } };
  if (err instanceof HttpFailure) return { status: err.status, body: { error: { code: err.code, message: err.message } } };
  if (err instanceof Error) {
    const m = err.message;
    if (/^Sign in/i.test(m)) return { status: 401, body: { error: { code: 'unauthorized', message: m } } };
    if (/cannot do this|Only .* accounts? can do this/i.test(m)) return { status: 403, body: { error: { code: 'forbidden', message: m } } };
    return { status: 400, body: { error: { code: 'error', message: m } } };
  }
  return { status: 500, body: { error: { code: 'internal', message: 'Something went wrong on the server.' } } };
}

/** A failure the API itself raises, such as a missing token or a malformed body. */
export class HttpFailure extends Error {
  constructor(readonly status: 400 | 401 | 403 | 429, readonly code: ApiError['code'], message: string) {
    super(message);
    this.name = 'HttpFailure';
  }
}
