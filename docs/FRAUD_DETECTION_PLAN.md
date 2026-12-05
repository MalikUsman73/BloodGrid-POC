# Prescription fraud detection: review and plan

Status: 2026-11-20. Steps A, B and C are built on branch `ccp1-final-prep` (section 10 lists what was built, the choices made and what is not yet deployed). Step D is deliberately left for later; section 11 explains how it would work.

## 1. Verdict

Reading the prescription with OCR is worth doing, but as a cross-check on what the seeker typed, not as the thing that decides. Today the file is only hashed; its contents are never read, so a seeker can upload any PDF and type whatever they like. OCR closes that gap: it lets the system compare what the document says with what was entered, and compare it with earlier requests. It will not catch a well-forged document, and handwritten prescriptions will read badly, so a person must stay in the loop for doubtful cases.

Recommendation: build a layered check in three steps, each useful on its own.

1. Make the checks that exist trustworthy (days, no OCR).
2. Add OCR as a prefill and mismatch check, with a risk score and a review queue (about a week).
3. Leave real-data tuning, hospital confirmation and image forensics for FYP-2.

## 2. What the code does today

Reviewed on `Donor-matching` (head 39fd92c).

| Piece | How it works | Gap |
| --- | --- | --- |
| Validation | PMDC format, MR number format, prescription age (over 30 days refused), units not above prescribed, group on prescription equals patient record | All values are typed by the seeker |
| File hash | Browser computes SHA-256; same hash on another account or patient is a high flag and the request is refused | The server trusts the hash the client sends and never recomputes it from the stored file. A modified client can send a fake hash. A re-saved, re-photographed or screenshotted copy has a different hash and passes |
| Patient history | Same hospital and record number registered earlier with another blood group is a high flag | The message tells the seeker which group was on record, which leaks another account's data |
| Doctor registry | PMDC looked up in a 10-row synthetic table | Not the real PMDC register; no check that the name matches the number |
| Burst and flags | 3 requests in 24 h, stale prescription, hospital mismatch, many units | Fixed thresholds, no score, no per-account history beyond the burst count |
| Donor reports | Two different donors reporting fraud or payment flag the account; later requests refused | Automatic and permanent; no review or appeal |
| Review | None. Rules decide alone | Wrongly refused users have no recourse |

## 3. Recommended pipeline

```
upload (PDF/JPG/PNG)
  -> store in private bucket
  -> Edge Function: recompute SHA-256 and a perceptual hash from the stored file
  -> OCR + field extraction (doctor, PMDC, hospital, date, blood group, units, patient name, MR number)
  -> compare extracted fields with typed fields
  -> compare hashes and fields with earlier requests and patients
  -> fraud signals -> risk score -> decision
        Verified   : donors contacted
        Unverified : donors contacted and told
        Review     : held for a person (new state)
        Rejected   : reasons shown, can correct and resubmit
```

### 3.1 OCR choice

| Option | Cost | Handwriting | Privacy | Fit |
| --- | --- | --- | --- | --- |
| Tesseract.js in the browser | Free | Poor; printed text only | File never leaves the device | Good for prefill and a first mismatch hint; cannot be trusted alone because the client is untrusted |
| Cloud OCR (Google Vision or Document AI, AWS Textract, Azure Document Intelligence) | Pay per page, a small free tier; check current pricing | Fair on print, weak on handwriting | Sends the document to a third party | Reliable server-side text and layout |
| Vision-capable LLM for structured extraction | Pay per image; check current pricing | Best of the three on messy handwriting | Sends the document to a third party; output is not deterministic | Best for pulling named fields out of varied layouts |

Recommended for the demo: Tesseract.js in the browser to prefill the form and show the seeker what was read, plus one server-side extraction (a cloud OCR or a vision model, behind a Supabase Edge Function, so the key stays server-side) run on submit. The server result is the one the checks use. Use only synthetic prescriptions with any third-party service; real patient documents need consent, a data agreement and a decision about where data may go. State this in the report.

### 3.2 Storing the result

New tables, all under Row Level Security:

- `prescription_extractions`: request id, engine and version, raw text, extracted fields as JSON, per-field confidence, per-field match against the typed value, SHA-256, perceptual hash, created at.
- `fraud_signals`: request id, code, severity, weight, evidence (JSON), created at. Replaces the flags JSON column so signals can be queried and tuned.
- `review_cases`: request id, status (Open, Cleared, Confirmed fraud), reviewer, note, opened and closed at.

Access: seekers read their own extraction and signals; only a reviewer role reads other accounts' cases; nobody reads another account's raw text. Raw text holds patient details, so set a retention period (for example delete raw text after 90 days, keep hashes and signals).

### 3.3 Comparison with previous data

- Exact duplicate: SHA-256 matches another request (exists today, make it server-side).
- Near duplicate: perceptual hash within a small Hamming distance of an earlier upload catches photos and screenshots of the same page.
- Same content, different file: the same doctor, PMDC, date, patient name and units seen earlier under another account.
- Identity: same MR number and hospital with a different name, birth year or blood group.
- Doctor: the PMDC number against the registry, and the name on the document against the registered name.
- Account: request rate, share of requests refused, donor reports, requests that ended with no donation.

## 4. Fraud signals and score

Keep the score explainable. Each signal has a weight; the sum maps to a decision, and the reasons are shown.

| Signal | Weight | Source |
| --- | --- | --- |
| Exact or near-duplicate file on another account or patient | 100 | hashes |
| Same patient record with a conflicting blood group or birth year | 100 | history |
| Account flagged by donor reports | 100 | reports |
| Typed field disagrees with extracted field (group, units, PMDC, date) | 40 each | OCR |
| PMDC not in registry, or name does not match the registered doctor | 30 | registry |
| OCR confidence too low to read a required field | 20 | OCR |
| Hospital on prescription differs from patient record | 25 | typed or OCR |
| Prescription older than 7 days | 15 | date |
| Burst of requests | 25 | account |
| Many units on a routine request | 10 | request |

Suggested thresholds to start with: under 25 Verified; 25 to 59 Unverified; 60 to 99 Review; 100 or more Rejected (as today). These are starting points, to be tuned on the synthetic test set, not on real data.

Mismatch rule: a low-confidence read is never treated as fraud. It sends the request to Unverified or Review and asks the seeker to confirm the fields, because blurry photos are normal.

## 5. Privacy and security

- The file hash and extraction must be computed server-side. Add an Edge Function that reads the stored object, computes the hashes, runs extraction and writes the results; `submit_request` reads those results instead of trusting client values.
- Remove the blood group from the "patient record conflict" message. Say only that the record could not be verified.
- Keep the bucket private with signed links, as now. Reviewers get a signed link per case, logged.
- Third-party OCR is a disclosure of patient data. Use synthetic documents for FYP-1 and write down the consent and data-processing needs for real use.
- Log every automated decision with the signals and engine version so a decision can be explained.

## 6. False positives and appeals

- Refusals show the specific reason and let the seeker correct and resubmit.
- Add a Review state and a reviewer screen (a blood bank or admin role) with approve, reject and request-more-information.
- Donor reports create a review case instead of flagging the account automatically; flag only after a reviewer confirms.
- Allow a request to proceed as Unverified for medium risk, as today, so genuine urgent requests are not held up.
- Track the rate of refused and reviewed requests and how many were later cleared; that is the false-positive measure.

## 7. Scope: FYP-1 and later

| Step | What | Effort | When |
| --- | --- | --- | --- |
| A | Edge Function recomputes SHA-256; add perceptual hash and near-duplicate check; remove the data leak in the message; show reasons | 1 to 2 days | Before the final |
| B | OCR extraction (browser prefill plus one server-side engine), extraction table, mismatch signals, risk score, Review state and a simple reviewer screen | 5 to 7 days | Stretch for the final; otherwise FYP-2 |
| C | Synthetic prescription generator (templates, photos, rotations, deliberate forgeries) and an evaluation: field accuracy, duplicate detection recall, false-positive rate | 2 to 3 days | With B |
| D | Real PMDC register lookup, hospital confirmation callbacks, image-edit forensics, tuning on real data | Weeks | FYP-2 |

For the final presentation, A alone is a clear improvement and can be shown live. B is worth showing only if it is evaluated; an unmeasured OCR claim is weaker than an honest "next step".

## 8. Workaround if OCR is too heavy

Keep manual entry and strengthen it:

- Server-side SHA-256 and perceptual hash (step A).
- Cross-account identity checks, registry check with name match, risk score and review queue, with no OCR.
- The seeker photographs the prescription and the doctor's stamp; a reviewer or blood bank compares it with the typed fields for Unverified and Review cases only.
- For critical requests, route to a registered blood bank that confirms with the hospital by phone.

This covers duplicate reuse, which is the most likely abuse, and costs nothing in third-party fees.

## 9. Open decisions for Rizwan

1. OCR in scope for the final (step B), or only step A plus a documented plan?
2. Which engine, if B: browser-only, cloud OCR, or a vision model? This sets cost and privacy handling.
3. Reviewer role: a blood bank account, an admin account, or the team for the demo?
4. Should donor reports flag an account automatically, as today, or open a review case?

## 10. What was built (steps A, B, C)

Choices made, so the team can change them:

- OCR runs in the browser with Tesseract.js, so the document never leaves the device for reading. The result is advisory: a modified browser could send anything, so the server records it and checks it against the typed values but never treats it as proof. A low-confidence read is asked to be retaken, never treated as fraud.
- Reviewer: a separate `reviewer` role, created by the project owner in SQL and never by sign-up. The local demo account is `reviewer@bloodgrid.demo` / `ReviewDemo1!`. A blood-bank account could take the role later.
- Donor reports open a review case instead of flagging the account. A reviewer chooses Clear, Refuse (closes the request) or Fraud (closes it and flags the account).
- Synthetic documents only. No real patient data is used anywhere.

Creating a reviewer on the hosted project: sign up a normal account, then in the SQL editor run `update public.profiles set role = 'reviewer' where id = (select id from auth.users where email = '<their email>');`. Check the account is not a donor first, since a donor has a linked pool entry.

Built:

- Fingerprints: SHA-256 plus a 64-bit perceptual hash (`src/fraud/phash.ts`). An Edge Function (`supabase/functions/process-prescription`) recomputes both from the stored file. Without it the server falls back to the browser's hash and raises a medium flag, `hash-unconfirmed`, so a demo still works.
- Reading and comparing: `src/fraud/extract.ts` and `compare.ts` pull eight fields from the text and compare them with what was typed.
- Score: each flag has a weight. Under 25 is Verified, 25 to 59 Unverified (the request proceeds), 60 to 99 Review (held for a person), 100 or more or any high flag is Rejected. Every flag carries a plain-language reason shown to the seeker.
- Patient-record conflicts no longer reveal another account's blood group.
- Evaluation: `npm run evaluate:fraud` writes `docs/fraud-evaluation-results.txt`.

Evaluation findings (synthetic data, so indicative only):

- A clean read matches the typed values on every field, and a changed blood group, unit count, PMDC number or date is caught every time.
- The figures below simulate OCR errors. The real-engine measurement is in the paragraph that follows the list of what was built. OCR noise is the real risk. With simulated errors at 2% of characters, 11% of honest requests would see a mismatch; at 5%, 29%. This is why a mismatch is shown to the seeker to correct and why only combined signals send a request to review. Real Tesseract could not be run in the build sandbox (its language data was blocked), so these figures test the parser, not the engine. Re-run on real scans once there is consent for samples.
- The look-alike threshold was tuned from a sweep. At 6 bits, 11% of different pages looked alike, which would wrongly refuse honest requests. At 3 bits it is about 1%, with recall on re-saved copies around 87%. The threshold is 3. Sparse text pages carry little detail, so real photographs should do better, but this is not proven.
- A look-alike is Rejected, but because the hash can match an honest photo of the same page, that one rejection can be appealed (next section). Every other serious flag is still refused outright and nothing is saved.

Appeal flow (decided 2026-11-20): a request whose only serious flag is a look-alike file is saved closed with status Rejected, and the seeker sees the reasons and an Appeal button. The seeker writes a note (10 to 500 characters); the request becomes a review case (source Appeal) and moves to Review. A reviewer clears it (it becomes Verified and donors can be asked) or refuses it (closed). A request can be appealed once, and not while the same patient has another open request. A reused or byte-identical file, a conflicting patient record and a flagged account stay refused outright.

Real OCR measurement: `npm run evaluate:ocr` draws synthetic prescriptions in headless Chromium, reads them with the real Tesseract.js engine and runs the same parser and comparison the app uses (results in `docs/ocr-evaluation-results.txt`). On 30 documents per condition: a clean scan reads every field except two patient or doctor names (93 to 97%); a phone-like photo reads 97% of names and every other field; a poor photo (360 pixels wide, blurred, tilted) reads 80% of patient names, 93% of doctor names and every other field, with 13% of patient names not read. No honest request showed a mismatch in any condition. Running it exposed a parser fault (stray marks between the name and "Age" were kept in the name), now fixed and tested. These are printed Arial-style pages: handwriting, stamps, coloured paper, tables and real hospital layouts are not covered, and the language data came from the npm package `@tesseract.js-data/eng` (the browser downloads the same file from a CDN, which was blocked in the build sandbox). Remaining gaps: real prescriptions, handwriting, PDFs (not read in the browser), and Urdu text.

Not done: the Edge Function has been written but not deployed or run; server-side OCR; a browser test of the reviewer and appeal screens (that logic is covered by unit tests and SQL checks).

## 11. Later items: how they would work

These were left out of this iteration. This section describes how each could be done. What is not checked is stated plainly.

### 11.1 PMDC register lookup

What is known: the Pakistan Medical and Dental Council publishes a public search on its website (pmdc.pk) where a doctor can be found by registration number, full name or father's name. No API, bulk download or data-sharing arrangement for developers was found.

What was not verified: whether the site restricts automated queries (CAPTCHA, terms of use), the exact registration-number format across all categories, and the layout of a result. These should be checked by a person on the live site.

Procedure options, in order of recommendation:

1. Reviewer lookup now. When a request reaches Review, the reviewer screen shows the PMDC number and doctor name; the reviewer searches the public register by hand and records the result. No scraping, no legal exposure, and it fits the volume of an FYP.
2. Official access later. Write to the PMDC IT or registrar office asking for read access or a periodic export of registered doctors (number, name, status, category), explaining the purpose and the data safeguards. The answer decides whether an API, a file or nothing is possible.
3. Do not scrape the site. It may breach the site's terms, can break without warning, and a wrong "not found" would unfairly flag a real doctor.

When data is available: load it into the `doctors` table with a last-checked date; a number that is missing, suspended or held under a different name raises a flag; a stale entry falls back to Unverified rather than refusing anyone.

### 11.2 Hospital confirmation callbacks

Procedure: for a request that reaches Review, the hospital's blood-bank desk is asked to confirm that the patient, record number, units and prescription exist. Two ways to do it:

1. Phone: the reviewer calls a number taken from the hospital's own public site or from the registry the team maintains (never a number printed on the prescription), asks the desk to confirm, and records who confirmed and when.
2. Confirmation link: send the hospital desk a one-time link that shows only the request reference and units, with Confirm and Deny buttons. This needs the hospital to agree to take part.

Needs: an agreement with each hospital, a named contact, and a minimum-data rule (share only what is needed to confirm). Patient details are health data, so ask for the hospital's own policy and the university's ethics guidance before any real use. For the demo, a stand-in contact can show the flow with synthetic data.

### 11.3 Image-edit forensics

Methods: error-level analysis (re-save and see which regions compress differently), checks for inconsistent fonts or noise patterns, and reading file metadata for editing software. Use them only to raise a flag for a reviewer, never to refuse alone, because a phone photo, a screenshot or a compressed scan can look edited. Expect many false alarms on honest photos, so measure on a labelled set first. This is a research task and worth doing only after real samples exist.

### 11.4 Tuning on real data

Needs real, consented prescriptions and outcomes (which requests turned out genuine and which were fraud). With them: measure OCR accuracy per field on real photos, re-tune the flag weights and the Review line, and check the false-positive rate on genuine requests. Until then the weights are reasoned estimates. Legal and ethics needs: informed consent, anonymisation, storage limits and approval from the supervisor or ethics board, since the documents are health records.

## 12. Admin panel: suggested rights and screens (for discussion)

Keep the reviewer as the person who decides cases, and add an admin above them who manages people and rules but does not decide cases alone.

**Rights an admin should have**
- Create, suspend and remove reviewer and blood-bank accounts. This replaces the SQL step. Sign-up should never create them.
- See every account with its role, status, flag history and request counts; flag or unflag an account with a written reason.
- Reassign or override a case, and re-open a decided one, with a reason that is always recorded.
- Edit the reference data: hospitals, the doctor registry, blood banks and sectors.
- Change the fraud settings: flag weights, the Review and Reject lines, the look-alike threshold, the request-burst limit and the donor-report limit, each with a recorded before and after value.
- Read the audit log. Admins should not be able to edit or delete it.

**Rights an admin should not have**
- No access to prescription files or patient details by default. Open a document only through a logged "view" action with a reason.
- No silent edits to a request, a donor's availability or a donation record.
- No deletion of review cases or reports. Reports should be kept as evidence even after an account is cleared.
- Only a second admin can remove an admin, so one account cannot lock the team out.

**Screens worth building**
1. Dashboard: open cases and their age, requests by outcome (Verified, Unverified, Review, Rejected), appeal outcomes, and the share of reviewed requests later cleared (the false-positive rate).
2. Cases: the reviewer queue plus assignment, ageing and a filter by source (Automatic, Donor report, Appeal).
3. Accounts: search, role, flag status, history, suspend and restore.
4. Reference data: doctors, hospitals, blood banks, with the date each doctor was last checked against PMDC and a place to record the result of a manual lookup.
5. Fraud settings: the weights and thresholds with a "test on past requests" preview before saving.
6. Audit log: who did what and when, searchable and read-only.
7. Reports from donors: grouped by account so repeat reports are easy to see.

**Order to build in**: accounts with roles and the audit log first, then the dashboard, then reference data, then editable settings. Settings come last because a wrong weight changes who is refused.

## 13. Attack testing and hardening (2026-11-21)

Rizwan asked whether the checks give real protection. `tests/adversarial.test.ts` (19 tests) runs concrete attacks through the app's own request code. Before any change, 13 of the 19 were caught and 6 were not.

| # | Attack | Result |
| --- | --- | --- |
| 1 | One scanned prescription used by a second account | Refused |
| 2 | One account reusing its prescription for another patient | Refused |
| 3 | A re-photographed copy (different bytes, same picture) | Rejected, appealable |
| 4 | Document says another blood group than the one typed | Was Unverified; now Review |
| 5 | Document shows a different PMDC number than the one typed | Was Unverified; now Review |
| 6 | More units typed than the document shows | Unverified |
| 7 | Invented doctor number | Unverified, donors see the warning |
| 8 | Real doctor's number, different name | Unverified |
| 9 | Invented doctor, stale date and a units mismatch together | Review |
| 9b | Group and doctor number both contradicted, invented doctor | Refused |
| 10 | Skipping OCR on a photo so nothing is cross-checked | Was almost free (5); now 20 |
| 11 | Expired, future-dated and over-quantity prescriptions | Not accepted |
| 12 | Prescription blood group differs from the patient record | Not accepted |
| 13 | Another account claims the same record number with a different group | Refused, and the message leaks nothing |
| 14 | Spamming requests | Was Unverified at any volume; now the fifth earlier request in a day weighs 60 |
| 15 | One doctor's number used by many accounts in a day | Was not detected; new `doctor-burst` flag (30) from the fourth account |
| 16 | Account a reviewer confirmed as fraud raises another request | Refused |
| 17 | Second request for a patient who already has one open | Not accepted |
| 18 | Blurry photo | Asked to retake, never fraud |

Changes made to the logic (TypeScript and SQL kept identical, with SQL checks for them):

- A contradicted blood group or PMDC number now weighs 60 and holds the request for review on its own; units weigh 40 and the date 30. These are the fields a forger most wants to change.
- Request bursts: three or more earlier requests in a day still weigh 25; five or more weigh 60.
- New flag `doctor-burst` (30): three or more other accounts used the same PMDC number in 24 hours.
- OCR skipped on a photo weighs 20 instead of 5. Alone it still goes ahead, so a failed OCR download never blocks an honest request, but it now adds up with other signals. A PDF is never read in the browser, so it keeps 5.

What these checks cannot catch (stated plainly):

- A forged prescription written for a real, registered doctor with details typed to match. The PMDC registry here is a ten-doctor synthetic sample, so a real lookup is the missing control (see section 11).
- A browser that sends a made-up OCR reading equal to the typed values. OCR runs in the browser, so it is advisory. The real fix is reading the stored file on the server, which needs an OCR service or a vision model behind the Edge Function.
- A first-time forged document with a new picture. Duplicate detection only finds reuse.
- A genuine request with a mistyped detail may be sent to review. The false-review rate on real documents is unknown until there is real data.

So the system gives strong protection against reuse, re-photographing, careless forgery, volume abuse and the reuse of another person's record, and weak protection against a careful one-off forgery. A reviewer calling the hospital (section 11.2) is the control for those.
