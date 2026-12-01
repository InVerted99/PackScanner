# PackScanner

Scan the printed codes on packs, then save and copy them. Each user has their own account, and codes are stored encrypted on the server.

## Run it on your computer

Requires Node.js 20 or newer.

```
cd PackScanner/app
npm install
npm start
```

Then create your account (website sign-up is off by default):
```
npm run create-user -- yourname
```
It prints a temporary password. Open http://localhost:3000, and sign in. The app asks you to choose your own password before anything else.
In development mode the app uses a built-in PostgreSQL (PGlite) stored in `data/pgdata`, plus its own encryption key in `data/`. Stop `npm start` before running `create-user` locally, because the built-in database allows one program at a time. Your laptop webcam works on `localhost`.

Run the security and API tests with `npm test`.

## Put it online for free (Render + Neon)

- **Render** (free web service) runs the app and gives you an https address.
- **Neon** (free PostgreSQL database) stores accounts and codes. Codes are encrypted before they reach Neon, so Neon can't read them.

Both have free plans (as of my last check; free plans change, so read their pricing pages before you sign up).
On Render's free plan, the app **goes to sleep after about 15 minutes without visits**. The first visit after that takes 30–60 seconds. Neon's free database also pauses when unused and wakes in about a second.

### Step 1: Create the database on Neon
1. Sign up at https://neon.tech (signing in with GitHub or Google is fine).
2. Create a project named `packscanner`. Pick the region closest to where you'll deploy on Render (for example, US East for Render's Ohio or Virginia regions).
3. On the project dashboard, click **Connect** and copy the **connection string**. It looks like
   `postgresql://neondb_owner:XXXX@ep-cool-name-123456.us-east-2.aws.neon.tech/neondb?sslmode=require`
   This string contains the database password, so treat it like one.

### Step 2: Make your encryption key
On your computer, in `PackScanner/app`:
```
npm run gen-key
```
Copy the output and **save it in a password manager**. If you lose it, your saved codes can't be decrypted.

### Step 3: Create your account in the Neon database
Still on your computer, point the app at Neon and create your user. In PowerShell:
```
$env:DATABASE_URL = "paste-the-connection-string"
npm run create-user -- yourname
```
Write down the temporary password it prints, then close that PowerShell window so the connection string isn't left in it.
(Render's free plan has no Shell tab, which is why you do this step from your computer. The tables are created automatically the first time.)

### Step 4: Put the code on GitHub
1. Create a new **private** repository on GitHub.
2. Upload the **contents** of the `PackScanner/app` folder, so `package.json` and `render.yaml` sit at the top level.
   `.gitignore` already leaves out `node_modules/`, `data/` and `public/vendor/`.
   Never upload your key or connection string. They only go into Render's settings.

### Step 5: Deploy on Render
1. Sign up at https://render.com and connect your GitHub account.
2. Choose **New → Blueprint** and pick your repository. Render reads `render.yaml` and sets up a free web service named `packscanner`.
3. It asks for three values:
   - `ENCRYPTION_KEY`: the key from step 2
   - `APP_ORIGIN`: `https://packscanner.onrender.com` (if Render shows a different address after creating the service, update this setting to match exactly)
   - `DATABASE_URL`: the Neon connection string
4. Deploy. When it says **Live**, open the address on your phone, and sign in with the temporary password. The app makes you choose your own before continuing.

### Step 6: Check that rate limits see your real IP
Open `https://your-address/api/health`. The `yourIp` value should match your phone's or computer's public IP (search "what is my ip").
If it shows a different address that stays the same from every device, change the `TRUST_PROXY` setting on Render to `2` and check again.

### Optional: keep it awake
A free uptime monitor (for example UptimeRobot) can request `https://your-address/api/health` every 10 minutes, which stops the app from sleeping. Render's free plan includes enough hours for one service running all month. The health check doesn't touch the database, so Neon can still pause and save its free hours.

### All settings (environment variables)

| Variable | Required | Example | What it is |
|---|---|---|---|
| `NODE_ENV` | yes | `production` | Turns on secure cookies, HSTS and strict checks (set by `render.yaml`) |
| `ENCRYPTION_KEY` | yes | output of `npm run gen-key` | Encrypts saved codes. **Back it up.** |
| `APP_ORIGIN` | yes | `https://packscanner.onrender.com` | The exact public https address of the site |
| `DATABASE_URL` | yes | `postgresql://…neon.tech/neondb?sslmode=require` | Neon (or any PostgreSQL) connection string. TLS with full certificate checks is always used, except for `localhost`. |
| `DB_POOL_MAX` | no | `5` | Maximum open database connections |
| `TRUST_PROXY` | no | `1` (default) | Number of proxies in front of the app, so rate limits see each visitor's real IP |
| `REGISTRATION` | no | `open` | Leave unset to keep sign-up off (only you). Set to `open` to let anyone create an account. |
| `MAX_USERS` | no | `1000` | When sign-up is open, it closes after this many accounts |
| `MAX_CODES_PER_USER` | no | `5000` | Per-account limit |
| `RATE_LIMIT_SCALE` | no | `1` | Multiplies all rate limits |

The server refuses to start in production if `ENCRYPTION_KEY`, `APP_ORIGIN` or `DATABASE_URL` is missing or invalid, or if it can't reach the database.

### Other hosts (Docker)
The `Dockerfile` runs as a non-root user:
```
docker build -t packscanner .
docker run -d -p 3000:3000 -e ENCRYPTION_KEY=... -e APP_ORIGIN=https://your.domain -e DATABASE_URL=postgresql://... packscanner
```
The site must be served over https.

## Day-to-day tasks

Run these on your computer with `DATABASE_URL` set, as in step 3:
- **Add another person:** `npm run create-user -- theirname`, or set `REGISTRATION=open` on Render to let people sign up themselves.
- **Forgot a password:** `npm run reset-password -- <username>` prints a temporary password, unlocks the account and signs out all of its devices. They must choose a new password at their next sign-in.

Only these two commands should run against the live database from your computer. Don't run `npm start` with the Neon connection string locally: your computer would use a different encryption key and couldn't read the saved codes.

- **Backups:** use **Export** in the app's Saved tab now and then to keep your own copy. Don't count on the free database plan as your only backup. Keep `ENCRYPTION_KEY` in a password manager; without it, the codes in the database can't be read.
- **Updates:** run `npm audit` and `npm update` now and then, then push to GitHub. GitHub Actions runs `npm test`, and Render redeploys only after the tests pass.

## What protects it

| Threat | Protection |
|---|---|
| Stolen or guessed passwords | scrypt hashing (salted, memory-hard); minimum 10 characters; common passwords and passwords containing the username are rejected |
| Brute-force logins | 20 failed sign-ins per 15 minutes per IP; each account locks for 15 minutes after 10 wrong passwords; failed logins take the same time whether or not the user exists |
| Session theft | random 256-bit tokens in `__Host-` cookies that are HttpOnly, Secure and SameSite=Strict; only token hashes are stored; sessions expire after 7 idle days or 30 days total; a new session at every login; a password change signs out all other devices |
| Cross-site request forgery | Origin header check on every write, a per-session CSRF token in a header, and JSON-only request bodies |
| Seeing other users' data | every database query is scoped to the signed-in user, and each ciphertext is bound to its owner |
| Database leak | codes and notes encrypted with AES-256-GCM; duplicate detection uses keyed hashes, never the plain codes |
| SQL injection | prepared statements only |
| Cross-site scripting (XSS) | a strict Content-Security-Policy (no inline scripts, no third-party scripts); all user text is rendered as plain text |
| Bad or malicious input | strict schemas on every endpoint (unknown fields, wrong types and wrong lengths are rejected); body size limits of 16 KB (256 KB for imports); invisible and control characters stripped from notes |
| API abuse and spam | 900 API calls per 15 minutes per IP; 60 code changes per minute per user; 30 sign-up attempts and 5 new accounts per hour per IP; caps on total users and on codes per user |
| Clickjacking, sniffing, leaks | `frame-ancestors 'none'`, nosniff, no-referrer, HSTS, Permissions-Policy (camera only) |
| Error details | internal errors are logged on the server only; users get a generic message |

### Known limits

- Rate limits are kept in memory. They reset when the server restarts or wakes from sleep, and aren't shared if you run more than one copy. Account lockout after wrong passwords is stored in the database, so it survives restarts.
- With `REGISTRATION=open`, anyone can sign up. Accounts are isolated from each other, but bots can still sign up within the limits above. Lower `MAX_USERS` if that becomes a problem.
- There's no email, so password recovery is manual (see above).
- No software can be guaranteed unbreakable. Keep dependencies updated, and treat any report of a problem seriously.
