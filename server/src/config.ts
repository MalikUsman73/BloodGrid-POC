export interface Config {
  supabaseUrl: string;
  supabaseKey: string;
  port: number;
  corsOrigins: string[];
  rateLimitPerMin: number;
}

/** Reads settings from the environment and fails at start-up, with a clear message, if one is missing. */
export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const missing = ['SUPABASE_URL', 'SUPABASE_PUBLISHABLE_KEY'].filter((k) => !env[k]);
  if (missing.length > 0) throw new Error(`Missing environment variable${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}. See server/.env.example.`);
  const port = Number(env.PORT ?? 8787);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`PORT must be a number from 1 to 65535, got "${env.PORT}".`);
  const rateLimitPerMin = Number(env.RATE_LIMIT_PER_MIN ?? 240);
  if (!Number.isInteger(rateLimitPerMin) || rateLimitPerMin < 10) throw new Error(`RATE_LIMIT_PER_MIN must be a whole number of at least 10, got "${env.RATE_LIMIT_PER_MIN}".`);
  return {
    supabaseUrl: env.SUPABASE_URL as string,
    supabaseKey: env.SUPABASE_PUBLISHABLE_KEY as string,
    port,
    rateLimitPerMin,
    corsOrigins: (env.CORS_ORIGINS ?? '').split(',').map((o) => o.trim()).filter(Boolean),
  };
}
