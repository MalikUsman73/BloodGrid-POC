# CCP-1 demo script (about 8 minutes)

Run the live site, or locally with `npm run dev`. With no `.env.local` the app uses built-in synthetic data, so the demo works offline. Use a fresh browser profile or a private window so sign-up starts clean.

## Before you start (5 minutes)

1. Open the deployed site and a local copy (`npm run dev`) in separate tabs as a fallback.
2. Have a second window ready for the donor account.
3. Keep the CI run page open in a tab: green lint, typecheck, tests with coverage, build, database and browser jobs.
4. Have the benchmark table open (`docs/benchmark-results.txt`).

## Script

| Time | Do | Say |
| --- | --- | --- |
| 0:00 | Landing page | BloodGrid connects people who need blood with donors. This is CCP-1: choosing which donors to ask for a request. All donors are synthetic and anonymous. |
| 0:45 | Sign up as a recipient | Separate donor and recipient accounts, Supabase Auth, row level security so a user only sees their own data. |
| 1:30 | New request: add a patient, enter the doctor and PMDC number, upload a prescription, pick Urgent | A request starts from a patient record and an uploaded prescription, which is fingerprinted. |
| 2:30 | Submit; open the request | The rules ran first. A serious flag or several warnings refuse the request; one or two warnings let it through marked unverified, so a real request is not turned away. |
| 3:15 | Donors tab, then the screening funnel | Hard filters first: blood compatibility, availability, 90-day gap, 15 km radius, contact cap. Then the contact set is sized from the urgency. |
| 4:15 | Method comparison panel | The set is scored as a whole on four objectives: travel, recovery, fulfilment, preservation of scarce groups. NSGA-III searches for the best trade-offs, and nearest-donor, greedy and weighted-sum are shown beside it. |
| 5:15 | Click Simulate accept on a donor, then Donated with a thank-you note | Donors are asked in rounds with a widening radius. The seeker confirms who came; the donor sees the thank-you. |
| 6:00 | Raise a Critical request | A critical request also shows the nearest registered blood banks, and may take a donor who has only been asked, not yet accepted. |
| 6:45 | Raise a request reusing the same prescription file | Refused with the reasons shown; nothing is saved. This is the fraud check. |
| 7:15 | Switch to benchmark table | NSGA-III and the NSGA-II comparator match the exact front on pools small enough to enumerate. Hypervolume and the objective correlations are in the table. |
| 8:00 | CI page | 170+ tests, a database job that runs the SQL functions, and a browser test, all green. |

## If something fails

- No network or database: the app falls back to built-in data. Say so and continue.
- Sign-up blocked by email confirmation: turn off Confirm email in Supabase Auth (see the checklist in `docs/FINAL_CHECKLIST.md`), or use the local copy.
- A donor list that looks short: the radius widens per round; show the round indicator.

## Likely questions

- Why NSGA-III and not a weighted score? Four objectives conflict; a single weight hides the trade-off and the result changes with the weights.
- How do you know it is correct? On small pools it equals the exact enumeration (hypervolume ratio 1.000). On large pools the exact search can only cover a shortlist.
- Why not NSGA-II? It is built in as a comparator; see the benchmark.
- Is real data used? No. Synthetic only, generated from a seeded generator.
- What is not done? Blood bank accounts, CCP-2 integration (forecast risk term is switched off with beta = 0), tuning on real data.
