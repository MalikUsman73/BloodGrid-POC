// Computes the fingerprints of an uploaded prescription from the stored file itself, so the server never
// has to trust the hash a browser reports. The browser calls this right after uploading; submit_request
// then prefers the row written here (prescription_uploads) over any client-supplied hash.
//
// STATUS: written but not deployed or run. Deploy with `supabase functions deploy process-prescription`.
// It needs the default SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY secrets.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';
import { Image } from 'https://deno.land/x/imagescript@1.3.0/mod.ts';
import { dHashFromRGBA } from '../_shared/phash.ts';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const url = Deno.env.get('SUPABASE_URL')!;
    const caller = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } });
    const { data: { user } } = await caller.auth.getUser();
    if (!user) return json({ error: 'Not signed in.' }, 401);

    const { path } = await req.json();
    // A person may only register files in their own folder.
    if (typeof path !== 'string' || path.split('/')[0] !== user.id || path.includes('..')) return json({ error: 'Bad path.' }, 400);

    const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    const { data: blob, error } = await admin.storage.from('prescriptions').download(path);
    if (error || !blob) return json({ error: 'File not found.' }, 404);

    const bytes = new Uint8Array(await blob.arrayBuffer());
    const sha256 = hex(await crypto.subtle.digest('SHA-256', bytes));

    // PDFs and undecodable images get no perceptual hash; the look-alike check is skipped for them.
    let phash: string | null = null;
    try {
      const img = await Image.decode(bytes);
      const scale = Math.min(1, 256 / Math.max(img.width, img.height));
      const small = scale < 1 ? img.resize(Math.max(1, Math.round(img.width * scale)), Math.max(1, Math.round(img.height * scale))) : img;
      phash = dHashFromRGBA(small.bitmap, small.width, small.height);
    } catch { /* not a decodable image */ }

    const { error: upErr } = await admin.from('prescription_uploads').upsert({
      path, owner_id: user.id, sha256, phash: phash ? hexToBits(phash) : null,
    });
    if (upErr) return json({ error: upErr.message }, 500);
    return json({ ok: true });
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
});

/** 16 hex digits as a 64-character bit string, the form Postgres accepts for a bit(64) column. */
function hexToBits(h: string): string {
  return [...h].map((c) => parseInt(c, 16).toString(2).padStart(4, '0')).join('');
}
