# PackScanner

Scan the printed codes on packs, then save and copy them. Codes are stored encrypted on the server.

**Accounts are shared with [Flashtastic](https://github.com/InVerted99/flashtastic).** Both apps use the same Supabase project, so people sign up once (email, username, display name, password), confirm their email, and use the same login in both apps. Sign-up is invite-only: you add emails on Flashtastic's **Admin** page, and the same invite list covers both apps. Forgotten passwords are reset by email.

How it fits together:
- The page signs in with Supabase directly (supabase-js, served from this site).
- The Express server checks the Supabase access token on every request and stores codes, encrypted with `ENCRYPTION_KEY`, in a `packscanner` schema in the same Supabase database.
- The server logs in as its own database role, `packscanner_app`, which can only touch PackScanner's table plus two small lookups (see `db/packscanner.sql`). It can't read Flashtastic's decks.

## Run it on your computer

Requires Node.js 22.12 or newer and Docker Desktop.

1. Start Flashtastic's local Supabase (in the `flashtastic` folder): `npx supabase start`.
2. Create PackScanner's table and role in that database, and give the role a password for local use:
   ```
   docker exec -i supabase_db_flashtastic psql -U postgres < db/packscanner.sql
   docker exec -i supabase_db_flashtastic psql -U postgres -c "ALTER ROLE packscanner_app LOGIN PASSWORD 'local-dev-only'"
   ```
3. Allow email links to come back to PackScanner: in `flashtastic/supabase/config.toml`, add `"http://localhost:3001/**"` to `additional_redirect_urls`, then `npx supabase stop && npx supabase start`.
4. Start PackScanner on port 3001 (Flashtastic uses 3000). In PowerShell, in `PackScanner/app`:
   ```
   npm install
   $env:PORT = "3001"
   $env:SUPABASE_URL = "http://127.0.0.1:54321"
   $env:SUPABASE_ANON_KEY = "<ANON_KEY from: npx supabase status -o env>"
   $env:DATABASE_URL = "postgresql://packscanner_app:local-dev-only@127.0.0.1:54322/postgres"
   npm start
   ```
5. Open http://localhost:3001. Use an email that's on the invite list (Flashtastic's Admin page). Confirmation and reset emails arrive in Mailpit at http://127.0.0.1:54324.

In development the app makes its own encryption key in `data/`. Your laptop webcam works on `localhost`.

Run the tests with `npm test`. They don't need Supabase or Docker: they use PGlite (an embedded Postgres) with stand-ins for Supabase's tables, and sign their own test tokens.

## Put it online

PackScanner runs on **Vercel** (free Hobby plan), next to Flashtastic. Accounts and codes live in **Flashtastic's Supabase project**, so set that up first (see Flashtastic's README).

How it runs on Vercel (`vercel.json`):
- Static files in `public/` (the scripts, styles and the 11 MB OCR engine) are served by Vercel's CDN.
- The page (`views/index.html`) and the API (`/api/*`) run as one serverless function (`api/index.js`, the Express app), so the page always gets the strict security headers.
- The function runs in Sydney (`syd1`), next to the Supabase database (`ap-southeast-2`).
- Rate-limit counts are kept in the database (`packscanner.rate_limits`), so they're shared by every function instance.

Vercel doesn't sleep like Render's free plan, so no uptime ping is needed. The Hobby plan is for non-commercial use.

### Step 1: Prepare the Supabase project
In the Supabase dashboard of Flashtastic's project:
1. **SQL Editor:** paste and run `db/packscanner.sql`. (It's safe to run again; do that after updating PackScanner too, since new versions can add tables or columns.) Then give the server's role a strong password (use a password generator) and run:
   ```sql
   alter role packscanner_app login password 'paste-a-long-random-password';
   ```
2. **Authentication → URL Configuration → Redirect URLs:** add `https://packscanner.vercel.app/**` (your Vercel address), so confirmation and reset emails can come back to PackScanner.
3. **Authentication → Emails → SMTP Settings:** turn on custom SMTP with Resend (`smtp.resend.com`, port 465, user `resend`, password = a Resend API key) and a sender on your domain, e.g. `no-reply@yourdomain.com`. Supabase's built-in sender only allows a few emails per hour. Verify the domain in Resend first.
4. **Project Settings → Database → SSL Configuration:** download the CA certificate. The server uses it to verify it's really talking to Supabase.
5. **Connect** (top of the dashboard): copy the **Transaction pooler** connection string (port 6543, made for serverless), and change the user from `postgres.<project-ref>` to `packscanner_app.<project-ref>` and the password to the one from part 1. This is your `DATABASE_URL`. Treat it like a password.

Also confirm that Supabase Auth's password rules match Flashtastic's local config (Authentication → Providers → Email): minimum length 10, and lower and upper case letters plus digits required.

### Step 2: Make your encryption key
On your computer, in `PackScanner/app`, run `npm run gen-key`. Copy the output and **save it in a password manager**. If you lose it, your saved codes can't be decrypted.

### Step 3: Deploy on Vercel
1. In Vercel, choose **Add New → Project** and import this GitHub repository. Framework preset: **Other**. Leave the build and output settings alone (they come from `vercel.json`).
2. Under **Environment Variables**, add the values from the table below (for Production).
3. Deploy. If your address isn't `packscanner.vercel.app`, set `APP_ORIGIN` to the real one, update the Supabase redirect URL from Step 1, and redeploy.
4. Open the address on your phone and sign up with an invited email.

Vercel deploys every push to `main`. GitHub Actions runs `npm test` on the same push, but Vercel doesn't wait for it, so run `npm test` before you push.

### Step 4: Check that rate limits see your real IP
Open `https://your-address/api/health`. The `yourIp` value should match your public IP (search "what is my ip").

### All settings (environment variables)

| Variable | Required | Example | What it is |
|---|---|---|---|
| `NODE_ENV` | yes | `production` | Turns on HSTS and strict checks |
| `ENCRYPTION_KEY` | yes | output of `npm run gen-key` | Encrypts saved codes. **Back it up.** |
| `APP_ORIGIN` | yes | `https://packscanner.vercel.app` | The exact public https address of the site |
| `SUPABASE_URL` | yes | `https://abcd1234.supabase.co` | Flashtastic's Supabase project URL |
| `SUPABASE_ANON_KEY` | yes | `sb_publishable_…` | The project's public anon (publishable) key. It's meant to be public. |
| `DATABASE_URL` | yes | `postgresql://packscanner_app.abcd1234:…@aws-1-….pooler.supabase.com:6543/postgres` | Transaction pooler string for the `packscanner_app` role (Step 1) |
| `DATABASE_CA_CERT` | yes | contents of `prod-ca-2021.crt` | Supabase's database CA certificate (PEM). Multi-line is fine, or one line with `\n` for line breaks. |
| `DB_POOL_MAX` | no | `1` | Connections per function instance. Use `1` on Vercel; the pooler handles the rest. Default 5. |
| `TRUST_PROXY` | no | `1` (default) | Number of proxies in front of the app, so rate limits see each visitor's real IP |
| `MAX_CODES_PER_USER` | no | `5000` | Per-account limit |
| `RATE_LIMIT_SCALE` | no | `1` | Multiplies all rate limits |

A request fails with an error if a required setting is missing or invalid, or if the database can't be reached or `db/packscanner.sql` hasn't been run.

### Other hosts (Docker)
The `Dockerfile` runs the same app as a normal long-running server. Pass the same variables with `-e`. The site must be served over https.

## Day-to-day tasks

- **Invite someone:** add their email on Flashtastic's **Admin** page. They can then sign up in either app.
- **Forgot a password:** they use "Forgot password?" on the sign-in screen. The link works on the device that requested it.
- **Remove someone:** delete their account in Flashtastic (or Supabase → Authentication → Users). Their PackScanner codes are deleted with it, and their sessions stop working at once.
- **Backups:** use **Export** in the app's Saved tab now and then. Keep `ENCRYPTION_KEY` in a password manager; without it, the codes in the database can't be read.
- **Updates:** run `npm audit` and `npm update` now and then, run `npm test`, then push to GitHub. Vercel deploys `main` automatically.

## What protects it

| Threat | Protection |
|---|---|
| Stolen or guessed passwords | Supabase Auth (bcrypt); Flashtastic's rules: 10+ characters, upper and lower case and a number, common passwords rejected; email confirmation; a password change asks for the current password and signs out other devices |
| Brute-force logins and email spam | Supabase Auth's rate limits on sign-in, sign-up and reset emails; one error message for unknown email and wrong password |
| Strangers signing up | invite-only: a database trigger in Flashtastic rejects any email not on the allowlist |
| Forged or stolen tokens | every API call needs a Supabase access token, checked against Supabase's public signing keys (ES256/RS256 only; issuer, audience and expiry enforced); the token's session must still exist, so sign-out, "sign out everywhere" and account deletion take effect immediately |
| Cross-site request forgery | the API uses tokens in a header (never cookies), plus an Origin check on every write and JSON-only request bodies |
| Seeing other users' data | every query is scoped to the signed-in user, and each ciphertext is bound to its owner |
| Database leak | codes and notes encrypted with AES-256-GCM; duplicate detection uses keyed hashes, never the plain codes; the server's database role can't read Flashtastic's data |
| SQL injection | prepared statements only |
| Cross-site scripting (XSS) | a strict Content-Security-Policy (no inline scripts, no third-party scripts; only Supabase is allowed as an extra origin for API calls); all user text is rendered as plain text |
| Bad or malicious input | strict schemas on every endpoint; body size limits of 16 KB (256 KB for imports); invisible and control characters stripped from notes |
| API abuse | 900 API calls per 15 minutes per IP; 60 code changes per minute per user; 30 sign-up checks per hour per IP; a cap on codes per user |
| Clickjacking, sniffing, leaks | `frame-ancestors 'none'`, nosniff, no-referrer, HSTS, Permissions-Policy (camera only) |
| Error details | internal errors are logged on the server only; users get a generic message |

### Known limits

- The sign-in session is kept in the browser's local storage (supabase-js's default), not in an HttpOnly cookie. The strict CSP above is what keeps scripts from reading it.
- The sign-up check tells people whether an email is invited and whether a username is taken (the same messages Flashtastic shows). It's rate limited, but it does reveal that much.
- Email links (confirm, reset) must be opened in the same browser that asked for them.
- Rate limits use fixed windows, so a client can send up to twice its limit across the boundary between two windows. If the database is down, requests are refused rather than let through unlimited.
- No software can be guaranteed unbreakable. Keep dependencies updated, and treat any report of a problem seriously.
