import { createClient } from '@supabase/supabase-js';
import { SupabaseRepository } from '../../src/data/supabaseRepository';
import type { Deps } from './app';
import type { Config } from './config';

/**
 * The real dependencies. Each request gets a Supabase client that carries the caller's own token, so
 * Row Level Security and the database functions see the same user they would see from the browser.
 * The API holds no service-role key and can do nothing a signed-in user could not.
 */
export function supabaseDeps(config: Config): Deps {
  const clientFor = (token: string) =>
    createClient(config.supabaseUrl, config.supabaseKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { headers: { Authorization: `Bearer ${token}` } },
    });
  return {
    corsOrigins: config.corsOrigins,
    rateLimitPerMin: config.rateLimitPerMin,
    async authenticate(token) {
      const { data, error } = await clientFor(token).auth.getUser(token);
      if (error || !data.user) throw new Error('invalid token');
      return { userId: data.user.id };
    },
    repoFor: (token, userId) => new SupabaseRepository(clientFor(token), userId),
  };
}
