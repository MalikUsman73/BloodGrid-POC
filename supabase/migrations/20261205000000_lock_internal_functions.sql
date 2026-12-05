-- Internal helper functions must not be callable from the public API.
-- notify() lets a caller write a notification to any user, and log_admin() lets a caller write
-- an entry into the admin audit log. Earlier migrations revoked them from PUBLIC only, but
-- Supabase grants execute to anon and authenticated directly, so the revoke had no effect.
-- The functions that call them are SECURITY DEFINER and run as the owner, and trigger functions
-- are checked when the trigger is created, so nothing inside the database needs these grants.
revoke execute on function public.notify(uuid, text, text, text, text) from public, anon, authenticated;
revoke execute on function public.log_admin(text, text, text, jsonb) from public, anon, authenticated;
revoke execute on function public.notify_donor_asked() from public, anon, authenticated;
revoke execute on function public.notify_seeker_accepted() from public, anon, authenticated;
