# Deploying BloodGrid

Three pieces, each hosted on its own service:

| Piece | Where | Folder | What it needs |
|---|---|---|---|
| Database, sign-in, file storage | Supabase | `supabase/` | The migrations applied, a paid plan before real use |
| API | Railway (any container host works) | `server/` | Four to five settings, below |
| Web app | Vercel (any static host works) | repository root | Three settings, below |

The browser signs in with Supabase and sends every call to the API with its token. The API acts as that user and holds no service-role key.

## 1. Supabase

1. In the dashboard, Project Settings, API: copy the project URL and the publishable key.
2. Apply every file in `supabase/migrations/` in order. With the Supabase CLI: `supabase link --project-ref <ref>` then `supabase db push`. Or paste each file into the SQL editor in order.
3. Authentication, URL configuration: set Site URL to the web app address and add it to the redirect URLs.
4. Authentication, Providers, Email: **turn Confirm email on** before real users sign up. It is off only for demos. Set up custom SMTP (Authentication, SMTP settings) so confirmation and reset emails are delivered.
5. Create the first administrator: sign up as a recipient in the app, then in the SQL editor run `update public.profiles set role = 'admin' where id = (select id from auth.users where email = 'you@example.com');`. Everyone else is given a role from the Users screen.
6. Deploy the prescription Edge Function: `supabase functions deploy process-prescription`. Without it the server falls back to the browser's file hash and flags `hash-unconfirmed`.
7. Plan: the free plan pauses a project after a week of inactivity and has no daily backups. Use a paid plan for launch and turn on backups.

## 2. API on Railway

1. New project, Deploy from GitHub repo. `railway.json` at the repository root already points Railway at `server/Dockerfile` and `/health`.
2. Variables:
   - `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` (required)
   - `CORS_ORIGINS`: the web app address, for example `https://bloodgrid.vercel.app`. Comma-separate several.
   - `RATE_LIMIT_PER_MIN`: optional, default 240 per signed-in user and per address.
   - `PORT`: Railway sets it for you.
3. Generate a public domain. `https://<name>.up.railway.app/health` should answer `{"status":"ok"}`.

Any other container host works the same way: build with `docker build -f server/Dockerfile .` from the repository root and set the same variables.

## 3. Web app on Vercel

1. Import the repository. `vercel.json` sets the build and the output folder.
2. Environment variables (Production and Preview): `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_API_URL` (the Railway address). Redeploy after changing them, because they are baked in at build time.
3. Add the Vercel address to `CORS_ORIGINS` on Railway and to the Supabase redirect URLs.

## Checks after a deploy

- `GET <api>/health` answers ok.
- Sign up as a recipient on the web app; the Users screen shows the new account to an admin.
- A request moves from submission to donors and back.
- A blood bank account, once assigned a bank by an admin, sees its stock page.

## Still to do for a real launch

Privacy policy and terms text, a consent withdrawal and data export flow, uptime alerts on `/health`, and a tested database restore. These are tracked in `docs/IMPLEMENTATION_PLAN.md`, Phases 7 to 9.
