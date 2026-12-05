import { serve } from '@hono/node-server';
import { createApp } from './app';
import { loadConfig } from './config';
import { supabaseDeps } from './supabase';

const config = loadConfig();
const app = createApp(supabaseDeps(config));
serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`BloodGrid API listening on port ${info.port}`);
});
