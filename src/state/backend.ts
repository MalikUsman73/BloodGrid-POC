import type { SupabaseClient } from '@supabase/supabase-js';
import { LocalAuth } from '../auth/localAuth';
import { SupabaseAuth } from '../auth/supabaseAuth';
import type { AuthService } from '../auth/types';
import { createSupabaseClient } from '../data/client';
import { HttpRepository } from '../data/httpRepository';
import { LocalRepository } from '../data/localRepository';
import { SupabaseRepository } from '../data/supabaseRepository';
import type { Repository } from '../data';

export interface Backend {
  mode: 'supabase' | 'local';
  repo: Repository;
  auth: AuthService;
  client: SupabaseClient | null;
  /** Set when data goes through the BloodGrid API. */
  apiUrl?: string | null;
}

export function createLocalBackend(): Backend {
  const repo = new LocalRepository();
  return { mode: 'local', repo, auth: new LocalAuth(repo), client: null };
}

/**
 * Supabase handles sign-in either way. With an API address the data goes through the BloodGrid API;
 * without one the browser talks to Supabase directly, as before.
 */
export function createSupabaseBackend(url: string, key: string, apiUrl?: string): Backend {
  const client = createSupabaseClient(url, key);
  const repo = apiUrl
    ? new HttpRepository(apiUrl.replace(/\/+$/, ''), async () => (await client.auth.getSession()).data.session?.access_token ?? null)
    : new SupabaseRepository(client);
  return { mode: 'supabase', repo, auth: new SupabaseAuth(client), client, apiUrl: apiUrl?.replace(/\/+$/, '') ?? null };
}

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined;
const apiUrl = import.meta.env.VITE_API_URL as string | undefined;

/** The database when it is configured, otherwise the in-browser demo backend. */
export function createBackend(): Backend {
  return url && key ? createSupabaseBackend(url, key, apiUrl || undefined) : createLocalBackend();
}
