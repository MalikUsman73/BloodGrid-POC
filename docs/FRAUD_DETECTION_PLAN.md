# Prescription fraud detection: review and plan

Status: proposal, 2026-11-20. Nothing here is built yet.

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
