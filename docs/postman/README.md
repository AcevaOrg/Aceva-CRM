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
| Rate limiting (run last) | repeated failed sign-ins end in `status: "rate_limited"` with a wait time |

**Warning about the last request:** it blocks your computer's address from signing in to that server for up to 15 minutes
(the website too). Run it last, never against the live server. It writes failed-attempt rows for the made-up Emp-ID `ACV-9999`.

`knownEmpId` in the environment is empty on purpose: set it to a real Emp-ID only if you want that person to receive a reset
email while you compare a real answer with an unknown one.

## Run it without Postman

`npx newman run docs/postman/aceva-auth-security.postman_collection.json -e docs/postman/aceva-local.postman_environment.json`
against a backend you started yourself. The same behaviour is also locked in by the backend tests
`backend/test/auth-api-contract.test.ts` and `backend/test/m2-login.test.ts`.
