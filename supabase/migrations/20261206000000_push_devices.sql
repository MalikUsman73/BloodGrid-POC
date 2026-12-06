-- Phone push notifications: each signed-in phone stores its Firebase address here, and a trigger asks the
-- send-push Edge Function to deliver every new notification row. notify() itself is not changed.

create table public.device_tokens (
  token      text primary key,
  user_id    uuid not null references auth.users (id) on delete cascade,
  platform   text not null default 'android',
  updated_at timestamptz not null default now()
);
create index device_tokens_user_idx on public.device_tokens (user_id);

alter table public.device_tokens enable row level security;

create policy device_tokens_select_own on public.device_tokens for select to authenticated using (user_id = auth.uid());
create policy device_tokens_insert_own on public.device_tokens for insert to authenticated with check (user_id = auth.uid());
create policy device_tokens_update_own on public.device_tokens for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy device_tokens_delete_own on public.device_tokens for delete to authenticated using (user_id = auth.uid());

grant select, insert, update, delete on public.device_tokens to authenticated;

-- Calls the Edge Function for each new notification. The function address and shared secret are read from
-- the vault (names push_function_url and push_shared_secret); if either is missing nothing happens, so
-- notifications never fail because of push.
-- pg_net exists on hosted Supabase; a plain Postgres (for example the test database) simply skips push.
do $$ begin
  create extension if not exists pg_net with schema extensions;
exception when others then
  raise notice 'pg_net is not available; push calls are skipped';
end $$;

create or replace function public.push_on_notification() returns trigger
language plpgsql security definer set search_path = public, extensions, vault
as $$
declare
  fn_url text;
  secret text;
begin
  select decrypted_secret into fn_url from vault.decrypted_secrets where name = 'push_function_url';
  select decrypted_secret into secret from vault.decrypted_secrets where name = 'push_shared_secret';
  if fn_url is null or secret is null then return new; end if;
  perform net.http_post(
    url := fn_url,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-push-secret', secret),
    body := jsonb_build_object('user_id', new.user_id, 'title', new.title, 'body', new.body, 'link', new.link, 'kind', new.kind)
  );
  return new;
exception when others then
  return new;
end $$;

revoke all on function public.push_on_notification() from public, anon, authenticated;

-- The Edge Function checks the shared secret through this, so the secret lives only in the vault.
create or replace function public.push_secret_ok(candidate text) returns boolean
language plpgsql security definer set search_path = vault, public
as $$
begin
  return exists (select 1 from vault.decrypted_secrets where name = 'push_shared_secret' and decrypted_secret = candidate);
end $$;
revoke all on function public.push_secret_ok(text) from public, anon, authenticated;
grant execute on function public.push_secret_ok(text) to service_role;

create trigger notifications_push after insert on public.notifications
  for each row execute function public.push_on_notification();
