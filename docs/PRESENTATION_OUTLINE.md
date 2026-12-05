# FYP-1 final presentation outline (CCP-1)

About 12 slides for 10 to 12 minutes plus the live demo.

1. **Title and team.** BloodGrid, CCP-1 donor matching; names and supervisor.
2. **Problem.** Blood requests are handled by phone and social media; slow, unverified, donors over-contacted.
3. **Scope.** CCP-1 (this work) and CCP-2 (inter-bank communication and forecasting); what is in and out for FYP-1.
4. **Requirements.** Functional requirements covered by this module, with the traceability to tests.
5. **Architecture.** React front end, Supabase (Postgres, Auth, Storage, RLS), pure TypeScript engine, CI. Include the architecture diagram.
6. **Request pipeline.** Patient record, prescription, verification rules, rounds, seeker confirmation. One diagram.
7. **Matching model.** Hard filters, contact-set size, four objectives, set scoring.
8. **Optimiser.** NSGA-III with reference points, seeded from baselines, exact search as the check, time budget and fallback.
9. **Evidence.** Benchmark table: hypervolume and IGD for NSGA-III vs NSGA-II vs exact; objective correlation matrix; baselines comparison.
10. **Testing and CI.** Test counts by layer (unit, property, pipeline, SQL, browser), coverage threshold, pipeline stages.
11. **Live demo.** Follow `docs/DEMO_SCRIPT.md`.
12. **Limits and FYP-2 plan.** Synthetic data, no blood bank accounts yet, CCP-2 link, tuning on real data; timeline.

Speaker notes: keep slide 9 honest. On small pools both algorithms recover the full exact front, so the table shows they are correct, not that one beats the other. The comparison between them is on the larger-pool rows.
