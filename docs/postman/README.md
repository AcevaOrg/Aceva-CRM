# Postman checks for sign-in and forgot password

December 2026. `aceva-auth-security.postman_collection.json` and `aceva-local.postman_environment.json` check how the API
behaves for bad sign-ins and bad forgot-password requests. Import both into Postman (Import, then pick the environment
"Aceva local"), start the backend (`npm start` in `backend`), and run the collection.

## What the real API looks like (and why an earlier script failed)

An earlier script guessed paths and bodies, so every call got `404 Not Found`. The real ones:

| | Real | The script used |
|---|---|---|
| Sign in | `POST /api/v1/auth/login` with `{ "empId": "ACV-0007", "password": "..." }` | `/api/auth/login` with an email |
| Forgot password | `POST /api/v1/auth/password/forgot` with `{ "empId": "ACV-0007" }` | `/api/auth/forgot-password` with an email |

This system signs in with an **Emp-ID** (`ACV-` and at least 4 digits), not an email. Two behaviours are by design
(`docs/API.md`, and the website relies on them), so the checks expect them:

* A refused sign-in is **HTTP 200** with `{ "status": "invalid" }`, the same for a wrong password, an unknown Emp-ID and a
  disabled account. It is never 401, and it carries no session cookie.
* A blocked address is **HTTP 200** with `{ "status": "rate_limited", "retryAfterSec": n }`, never 429. The server slows an
  address down after 5 failures and blocks it after 15 within 15 minutes.
* Forgot password always answers `200 { "sent": true }` for a well-formed Emp-ID, whether or not the person exists. A badly
  formed body is `400`; a body over the size limit is `413`; there is no GET route (`404`).

## The checks

| Folder | Check |
|---|---|
| Login | SQL injection in the Emp-ID is refused (400); in the password it gets the normal refusal; a wrong password is refused with no session; the refusal is generic and identical for any Emp-ID |
| Forgot password | the standard answer; invalid format, missing, empty are 400; a very long value is 400/413, never 5xx; GET is 404; a second Emp-ID gets exactly the same answer as the first (the comparison is made between two requests, so the first answer is always read before it is compared) |
| Website pages and API (anonymous visitor) | needs `siteUrl` (the website) and `baseUrl` (the API): a signed-in screen (`/settings`, `/`, `/tasks`) answers a visitor with no sign-in cookie with a redirect to `/login` (redirects are switched off for these requests, so the website's own answer is read); `/login` is open; an unknown address is a plain 404; the API refuses `GET /auth/me` and `GET /attendance/today` with 401, also with a made-up session cookie |
| Rate limiting (run last) | repeated failed sign-ins end in `status: "rate_limited"` with a wait time |

**Warning about the last request:** it blocks your computer's address from signing in to that server for up to 15 minutes
(the website too). Run it last, never against the live server. It writes failed-attempt rows for the made-up Emp-ID `ACV-9999`.

`knownEmpId` in the environment is empty on purpose: set it to a real Emp-ID only if you want that person to receive a reset
email while you compare a real answer with an unknown one.

## If another script reports failures like these

A longer "website security" script (page, header and sign-in checks) was run against the website and reported failures. Going
through them:

| Reported | What it is | What to do |
|---|---|---|
| `X-Powered-By` is exposed | Fixed: the website sends no such header (`poweredByHeader: false` in `frontend/next.config.ts`); the check passes in the later run | Nothing. The summary text still described an older run |
| "no unresolved placeholders" | The script's pattern matched the word `undefined` inside the page's own JavaScript | Strip `<script>` and `<style>` before looking |
| Sign-in / forgot-password: `expected 404 ...`, "CONFIG: path exists" | The script's `CFG.loginPath` and `CFG.forgotPath` are invented paths (`/api/auth/login`, `/api/auth/forgot-password`) | Use the real ones in the table above: `/api/v1/auth/login` and `/api/v1/auth/password/forgot`, with an Emp-ID body, not an email |
| Wrong password "returns 400/401/403" | By design a refused sign-in is HTTP 200 with `{ "status": "invalid" }` | Expect 200 and `status: "invalid"` |
| Rate limit "returns 429" | By design a blocked address gets HTTP 200 with `{ "status": "rate_limited", "retryAfterSec": n }` | Expect that, after more than 15 failed attempts, on a test server only |
| "same response for a known and an unknown email" read `NaN` | The script compared before the first request had finished | Wait for both requests, then compare |
| `/api/me`, `/api/user`, `/api/users` ... "not readable (404)" | Those paths do not exist, so a 404 proves nothing | Use `GET /api/v1/auth/me` and `GET /api/v1/attendance/today`: both answer 401 without a session (the folder above) |
| **`/settings` is open to an anonymous visitor (200)** | **Real, and fixed.** Every signed-in screen was sent as an empty page shell to anyone, and the browser then moved to `/login`. No company data was in it (the API checks the session on every request), but a visitor without a sign-in should not be handed the screens. | The website now answers a visitor with no session cookie with `307 /login` before anything is rendered (`frontend/src/proxy.ts`). Only live mode, with the API on the website's own address (as on the server). It checks that the cookie is there, not that it is real: the API stays the judge |

**Home page checks:** `/` is the signed-in Home screen, not a public front page. For a visitor with no sign-in it now redirects
to `/login`, so a script that expects `/` to answer `200` with the title "Home" must test `/login` (the public page) instead.

## Run it without Postman

`npx newman run docs/postman/aceva-auth-security.postman_collection.json -e docs/postman/aceva-local.postman_environment.json`
against a backend you started yourself. The same behaviour is also locked in by the backend tests
`backend/test/auth-api-contract.test.ts` and `backend/test/m2-login.test.ts`.
