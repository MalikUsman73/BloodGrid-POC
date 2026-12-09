// Delivers one notification to every phone the person has signed in on, through Firebase Cloud Messaging.
// Called by the database trigger push_on_notification. Secrets (set in the project, never in the repo):
//   FCM_SERVICE_ACCOUNT    the Firebase service account JSON
// The caller's x-push-secret header is checked against the vault entry push_shared_secret (push_secret_ok).
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase to every Edge Function.
import { createClient } from 'npm:@supabase/supabase-js@2';

const b64url = (data: ArrayBuffer | string) => {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data);
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

async function accessToken(sa: { client_email: string; private_key: string }): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64url(JSON.stringify({
    iss: sa.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging',
    aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600,
  }));
  const pem = sa.private_key.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const key = await crypto.subtle.importKey('pkcs8', Uint8Array.from(atob(pem), (c) => c.charCodeAt(0)),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(`${header}.${claim}`));
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${header}.${claim}.${b64url(sig)}` }),
  });
  const json = await res.json();
  if (!json.access_token) throw new Error('Firebase sign-in failed');
  return json.access_token;
}

Deno.serve(async (req) => {
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const { data: ok } = await db.rpc('push_secret_ok', { candidate: req.headers.get('x-push-secret') ?? '' });
  if (ok !== true) return new Response('forbidden', { status: 403 });
  const n = await req.json() as { user_id: string; title: string; body?: string; link?: string | null };
  const sa = JSON.parse(Deno.env.get('FCM_SERVICE_ACCOUNT') ?? '{}');
  if (!sa.client_email) return new Response('push not configured', { status: 200 });

  const { data: tokens } = await db.from('device_tokens').select('token').eq('user_id', n.user_id);
  if (!tokens?.length) return new Response('no devices', { status: 200 });

  const bearer = await accessToken(sa);
  let sent = 0;
  for (const { token } of tokens) {
    const res = await fetch(`https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`, {
      method: 'POST', headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: { token, notification: { title: n.title, body: n.body ?? '' }, data: { link: n.link ?? '' }, android: { priority: 'HIGH' } } }),
    });
    if (res.ok) sent++;
    else if (res.status === 404) await db.from('device_tokens').delete().eq('token', token); // dead address
  }
  return new Response(JSON.stringify({ sent }), { headers: { 'Content-Type': 'application/json' } });
});
