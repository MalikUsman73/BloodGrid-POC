# Items that need the owner's dashboards

None of these can be done from the code.

## Supabase (project smvyodhfgkuhrxwgwctu)
- [ ] Authentication, URL configuration: set Site URL to the deployed address and add it and `http://localhost:5173` to the redirect URLs.
- [ ] Authentication, Providers, Email: turn off "Confirm email" for the demo (sign-up otherwise waits for an email link).
- [ ] Check that migrations `20261019000000` and `20261019000001` are applied to the hosted project (the repo has them; the hosted database may not). On 2026-11-21 the hosted `bloodgrid-demo` project had only the older tables and none of these.
- [ ] Apply migration `20261120000000_fraud_detection` to the hosted project (review cases, perceptual hash, risk score, reviewer role).
- [ ] Create the reviewer account: sign up a user, then in the SQL editor insert a `profiles` row with role `reviewer` for them (sign-up cannot create reviewers). See the migration header.
- [ ] Deploy the Edge Function: `supabase functions deploy process-prescription`. It is written but has not been deployed or run. Without it the server falls back to the browser's hash and flags `hash-unconfirmed`.
- [ ] Remove the stray test functions t1, t2, t3 from the extensions schema.
- [ ] Storage: confirm the private prescription bucket exists after the migration.

## Hosting
- [ ] Vercel: set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`, then redeploy.
- [ ] GitHub, Settings, Pages: set the source to GitHub Actions.
- [ ] GitHub, Settings, Secrets and variables, Actions, Variables: add the same two `VITE_` variables. The Pages deploy job only runs on pushes to `main`.

## GitHub
- [ ] Branch protection on `main` (pull request and CI required) and on `Donor-matching`.
- [ ] Decide when Donor-matching is merged to main; the CI deploy only publishes from main.
- [ ] Commits and reviews from the other two members, if the rubric asks for evidence from all three.

## Presentation
- [ ] Book the slot; confirm the report deadline.
- [ ] Build the slides from `docs/PRESENTATION_OUTLINE.md`; add the architecture diagram (still missing).
- [ ] Rehearse `docs/DEMO_SCRIPT.md` once against the deployed site.
