# BloodGrid API

The dedicated backend. The web app sends its requests here; the API checks who is calling and acts as that person against Supabase (Postgres, Auth, Storage). Supabase stays the data layer, and the database rules (Row Level Security and the SQL functions) still decide what each account may do.

```
 browser (web app) --token--> BloodGrid API --same token--> Supabase (Postgres, Auth, Storage)
        |                                                         ^
        +-- sign-in only ------------------------------------------+
```

- **Identity** stays with Supabase Auth. The browser signs in there, and sends its access token as `Authorization: Bearer ...`.
- **The API holds no service-role key.** Each request gets a Supabase client carrying the caller's own token, so the API can do nothing the signed-in user could not. A leak of the API's settings exposes only the public key.
- **Rules live in one place.** Request verification, the state machine and permissions are in `src/` (shared with the web app) and in the database. The API adds validation of what arrives, uploads, and a stable HTTP contract.

## Run it

```bash
cd server
npm install
cp .env.example .env     # fill in SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY
npm run dev              # http://localhost:8787, reloads on change
```

`npm run dev` reads `server/.env`. In production set the same variables in your host's settings (or pass `--env-file` to Docker).

| Setting | Meaning |
| --- | --- |
| `SUPABASE_URL` | Your project URL |
| `SUPABASE_PUBLISHABLE_KEY` | The public (publishable) key. Not the service-role key |
| `PORT` | Port to listen on. Default 8787 |
| `CORS_ORIGINS` | Comma-separated origins allowed to call it from a browser, for example your hosted web app |

The server stops at start-up with a clear message if a required setting is missing.

## Point the web app at it

Set `VITE_API_URL` when building the web app (for example `https://api.example.com`). Without it the web app talks to Supabase directly, as before, so the two can be switched at any time. The web app checks `GET /health` at start-up and falls back to its offline demo if the API cannot be reached.

## Host it

Two ways, both from the repository root:

**Node.** `cd server && npm ci && npm run build` produces one self-contained file, `server/dist/index.js`. Copy it to any machine with Node 20 or later, set the four settings, and run `node index.js`. Put it behind HTTPS (a reverse proxy, or your platform's own).

**Docker.**

```bash
docker build -f server/Dockerfile -t bloodgrid-api .
docker run -p 8787:8787 --env-file server/.env bloodgrid-api
```

Anything that runs a container or a Node process will do (a small VM, Render, Railway, Fly.io). It keeps no state, so it can run as one instance or several. Check it with `GET /health`.

Step-by-step setup for Railway, Vercel and Supabase is in `docs/DEPLOYMENT.md`. Before the first deploy, apply the Supabase migrations in `supabase/migrations/`, and set `CORS_ORIGINS` to the address of the web app.

## Endpoints

Everything under `/v1` needs a bearer token. `GET /health` does not.

| Area | Endpoints |
| --- | --- |
| Pool and banks | `GET /v1/pool?sector=`, `GET /v1/banks` |
| Patients | `GET /v1/patients`, `POST /v1/patients` |
| Requests | `GET /v1/requests`, `GET /v1/requests/:id`, `POST /v1/requests` (multipart: `meta` JSON and `file`), `POST /v1/requests/:id/cancel`, `/appeal`, `/rounds`, `GET /v1/requests/:id/prescription-url` |
| Offers | `POST /v1/offers/:id/respond`, `POST /v1/offers/:id/confirm` |
| Donor | `GET /v1/donor/profile`, `GET /v1/donor/offers`, `PUT /v1/donor/availability` |
| Reports | `POST /v1/reports`, `GET /v1/reports/mine` |
| Review | `GET /v1/review/cases`, `GET /v1/review/cases/:id`, `POST /v1/review/cases/:id/decision` |
| Admin | `GET /v1/admin/overview`, `/users`, `/requests`, `/donors`, `/reports`, `/match-audit`, `/actions`, `/banks`; `POST /v1/admin/users/:id/role`, `/flag`, `/suspend`; `POST /v1/admin/requests/:id/cancel`; `PUT /v1/admin/donors/:id/availability`; `PUT /v1/admin/banks` |

Errors are JSON: `{ "error": { "code", "message", "flags"?, "fields"? } }`. Statuses: 400 bad input, 401 not signed in, 403 not allowed for that account, 409 a donor was taken by another request, 422 the request failed verification (with `flags`) or a field was rejected (with `fields`).

## Adding features (FYP 2)

Each area is one file in `src/routes/`, registered in `src/app.ts`. A new module (inter-bank communication, a forecasting endpoint, a matching service call) is a new route file, plus new methods on the shared `Repository` in `src/data/types.ts` so the web app and the in-browser demo stay in step. Work that must not run in a user's session (a scheduled job, a call into a Python model service) can use a service credential, kept in this server's environment only and never sent to the browser.

## Tests

```bash
npm test      # contract tests: the web app's client against this API, on the in-memory backend
npm run typecheck
```

The tests run the real rules on the in-memory backend and fake only identity, so they need no database or network.
