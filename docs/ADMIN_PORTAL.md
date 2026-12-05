# Admin portal

The admin portal is the operator's view of BloodGrid: who has an account, what is happening to requests, the donor pool, the blood bank registry, and the review and audit trails. It lives under `/admin` and is open only to accounts with the `admin` role.

## Creating an administrator

Admin accounts are never created by sign-up (the sign-up trigger accepts only `donor` and `recipient`). The project owner promotes an existing account in the SQL editor:

```sql
update public.profiles set role = 'admin'
 where id = (select id from auth.users where email = 'owner@example.com');
```

Once one administrator exists, further staff roles (blood bank, reviewer, admin) are given from **Users** in the portal.

Without a database configured the app runs on its in-browser demo backend. The demo administrator is `admin@bloodgrid.demo` with password `AdminDemo1!`.

## What it does

| Screen | What an administrator can do |
| --- | --- |
| Overview | Counts of accounts, requests by state, held cases, donor pool, blood banks; links to anything waiting for a person |
| Users | Search accounts; change a staff role; flag or unflag; suspend or restore |
| Requests | See every live request with its checks, risk score and round; cancel one |
| Donors | See the pool (code, group, sector, history only); switch a donor off or on |
| Banks | Add, edit, and switch off the blood banks that seekers are shown on a critical request |
| Safety | Work the same review cases as reviewers; read donor reports (donors are never named) |
| Audit | Every administrator action with its note; every matching run with its pool, front and algorithm |

Every write asks for a note of 5 to 300 characters, which is stored in `admin_actions` with the administrator, the target and the details.

## Rules

- Authorisation is in the database. Every `admin_*` function starts with `require_admin()`; none is callable without a session. The browser only routes.
- An administrator cannot change or suspend their own account, cannot suspend another administrator, and cannot change a donor account's role (it is tied to a donor record).
- Patient names, prescriptions and donor identities are not in the admin lists. A held case shows the patient and document to reviewers and administrators exactly as it does today.
- Suspending an account sets `profiles.suspended`, bans the Supabase auth user (`banned_until`), closes the account's open requests and takes a donor out of the pool. Supabase refuses sign-in and token refresh for a banned user; an access token already issued stays valid until it expires (an hour by default). The app signs a suspended account out on its next profile check.
- A suspended administrator or reviewer has no role at once, because `is_admin()` and `is_reviewer()` check `suspended`.
- `is_reviewer()` also returns true for administrators, so they can open and decide review cases.

## Where the code is

| Path | Contents |
| --- | --- |
| `supabase/migrations/20261125000000_admin_portal.sql` | Role, `suspended`, `blood_banks.active`, `admin_actions`, and the `admin_*` functions |
| `supabase/tests/20_admin.sql` | SQL checks: every function refused to non-admins, each write, the log |
| `src/data/types.ts` | `Repository` admin methods and their types |
| `src/data/supabaseRepository.ts`, `src/data/localRepository.ts` | The two implementations |
| `src/screens/admin/` | The screens |
| `tests/admin.test.ts`, `e2e/admin.spec.ts` | Unit and browser tests |

## Deploying

Apply the new migration before deploying the app: the app now reads `profiles.suspended` when it loads a profile.
