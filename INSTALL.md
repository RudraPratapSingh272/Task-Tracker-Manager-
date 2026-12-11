# Task Tracker · Installation & Deployment

Stack: **Node.js 20+ (Express)** back end · **HTML/CSS/JavaScript + Bootstrap 5 + Chart.js** front end (no build step) · **MySQL 8 / MariaDB 10.4+** · **Nodemailer (SMTP)** · **Google Gemini** (text with function calling) + **Gemini Live** (real-time voice).

```
server/            Express app
  index.js         entry point (pages, auth, API mount, scheduler)
  config.js        reads .env
  routes/api.js    REST API  (/api?r=<route>)
  services/        tasks, notifications, mailer, reports
  ai/              Gemini client + function-calling tools
  jobs/            reminders, overdue alerts, daily/weekly summaries
  views/           page templates (server-rendered HTML shells)
  scripts/         db-init, create-admin
public/assets/     CSS, JS (chatbot, Gemini Live client, pages), images
database/schema.sql
uploads/           task attachments (not web-accessible; served via API with auth)
.env.example       all configuration
```

---

## 1. Requirements

| | |
|---|---|
| Hosting | A Hostinger plan that runs **Node.js apps** (Business / Cloud web hosting with Node.js support, or any VPS). Basic shared plans that only run PHP cannot keep a Node server running. |
| Node.js | 20 or newer (22 LTS recommended) |
| Database | MySQL 8.0+ or MariaDB 10.4+ |
| Email | Any SMTP mailbox (Hostinger email works: `smtp.hostinger.com`) |
| AI | A Google AI Studio API key with access to `gemini-3.8-flash` and `gemini-3.8-live` |
| HTTPS | Required for the microphone (browsers only allow mic access on HTTPS or localhost) |

## 2. Run locally

```bash
npm install
cp .env.example .env          # then edit DB_*, SESSION_SECRET, GEMINI_API_KEY, MAIL_*
npm run db:init               # creates tables + seed categories/settings
npm start                     # http://localhost:3000  → redirects to /setup
```

Open `http://localhost:3000/setup`, create the first administrator, then sign in.
(Alternatively: `npm run create-admin -- admin "StrongPass123" "Your Name" you@example.com`.)

Gemini Live conversations and spoken chat replies use the masculine `Charon` voice by default. To change it, set both `GEMINI_LIVE_VOICE` and `GEMINI_TTS_VOICE` to the same supported voice. If Gemini speech is unavailable, the browser fallback only uses a voice it can identify as masculine; available voices depend on the browser and operating system.

## 3. Deploy on Vercel

The repository includes a root Express entry point and `vercel.json`; Vercel deploys the app as a serverless function. Static files in `public/` are served by Vercel's CDN.

1. Import this GitHub repository into Vercel and deploy the `main` branch.
2. Add the environment variables from `.env.example` in **Project Settings → Environment Variables**. Use a publicly reachable MySQL 8 / MariaDB database; Vercel does not provide a MySQL server for this app. Set `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASS`, a long random `SESSION_SECRET`, `APP_URL` to the deployed URL, and `TRUST_PROXY=1`.
3. Run `npm run db:init` from a machine that can connect to that database before opening the app. Alternatively, import `database/schema.sql` and the migration files.
4. Set a long random `CRON_SECRET` in Vercel. The daily Vercel Cron calls `/api/cron` with this secret at 03:35 UTC (09:05 in the default `Asia/Kolkata` timezone). Keep `INTERNAL_SCHEDULER=0` on Vercel; scheduled jobs are not run by a persistent process there. The Vercel invocation also runs housekeeping, which otherwise runs at 03:00 in the app timezone.
5. Add `GEMINI_API_KEY` and the SMTP settings if you want AI and email features. Open `/setup` on the deployed URL to create the administrator.

**File attachments are not durable on Vercel:** the app writes uploads to the function's temporary `/tmp` directory, which can disappear between invocations. Configure a persistent object-storage service before relying on attachments in production. Database sessions and task data remain in MySQL.

## 4. Deploy on Hostinger

### 3.1 Create the database
1. hPanel → **Databases → MySQL Databases** → create a database + user, and note the name, user and password.
2. Either open **phpMyAdmin → Import** and upload `database/schema.sql` (then also import each file in `database/migrations/`), **or** run `npm run db:init` after step 3.3, which does both.
3. Upgrading an existing installation: run `npm run db:migrate`. New columns are also added automatically when the server starts.

### 3.2 Create an email account for notifications
hPanel → **Emails** → create, for example, `tasks@yourdomain.com`. SMTP: `smtp.hostinger.com`, port `465` with SSL (`MAIL_SECURE=1`) or `587` with STARTTLS (`MAIL_SECURE=0`).

### 3.3 Create the Node.js app
1. hPanel → **Websites → Add website → Node.js app** (or open your site → **Node.js**).
2. Upload this project as a ZIP (without `node_modules`), or connect the GitHub repository.
3. Settings:
   - **Node version:** 20 or 22
   - **Entry file / start command:** `server/index.js` / `npm start`
   - **Install command:** `npm install` (no build step is needed)
4. **Environment variables:** add every key from `.env.example` with your real values. At minimum: `SESSION_SECRET`, `APP_URL`, `DB_*`, `MAIL_*`, `GEMINI_API_KEY`. Keep `TRUST_PROXY=1` (Hostinger terminates HTTPS in front of Node). Alternatively upload a `.env` file to the app root; it is never served to browsers.
5. Deploy/restart the app, attach your domain or subdomain, and enable **SSL** for it.
6. Visit `https://your-domain/setup` → create the admin account.

### 3.4 Background jobs (reminders, overdue alerts, summaries)
The app has an **internal hourly scheduler** (`INTERNAL_SCHEDULER=1`). Because a hosting platform may idle or restart Node apps, also add a **Hostinger cron job** as a safety net. Every job is idempotent: emails are de-duplicated through `email_logs`, so running both never sends anything twice.

hPanel → **Advanced → Cron Jobs** → custom command, **every hour** (`5 * * * *`):

```
cd /home/<user>/<path-to-app> && /usr/bin/env node server/jobs/run.js due >> /home/<user>/task-tracker-cron.log 2>&1
```

If `node` is not on the cron PATH, use the full Node binary path shown in your Node.js app panel or SSH (`which node`). Individual jobs: `reminders`, `daily`, `weekly`, `cleanup`.

Reminder timing (days before the deadline, send hour, overdue repeat interval, summary day) is configured in **Settings** inside the app.

### 3.5 Your logo
Put the official logo at `public/assets/img/logo.png` (square, at least 128×128). It replaces the placeholder automatically and is shown in a circle.

### 3.6 Accounts, sign-up and password reset
- **Create account** on the sign-in page lets staff register themselves. By default an administrator must approve each request in **Team Members** (admins are notified in the app and by email). Both options can be switched off in **Settings**.
- **Forgot password?** emails a one-time link that is valid for 1 hour (only a hash of the token is stored). It needs working SMTP. In development the link is also printed to the server console when email is off.
- Administrators can always set a new password for anyone from **Team Members → Edit profile**.

---

## 5. How the AI works

```
Text:  browser → POST /api?r=ai.chat → Gemini generateContent (tools) ⇄ server executes tools → MySQL → reply
Voice: browser → POST /api?r=ai.live_token → server mints a single-use ephemeral token (30 min, locked to model, prompt, tools)
       browser ⇄ Gemini Live WebSocket (16 kHz PCM mic in, 24 kHz audio + transcripts out)
       Gemini toolCall → browser → POST /api?r=ai.tool → server executes with the user's permissions → toolResponse
```

- The permanent `GEMINI_API_KEY` never leaves the server. The browser only receives a short-lived token that is locked to the Live model and to this user's system prompt and tool list.
- **Both channels use the same function declarations, the same system prompt, and the same executor** (`server/ai/tools.js`), which calls the same task service as the normal UI. Permissions, history, notifications and emails are therefore identical whether a task is created by form, by chat or by voice.
- Gemini can only *request* one of 13 declared functions (`create_task`, `update_task`, `assign_task`, `change_task_status`, `update_deadline`, `delete_task`, `bulk_update_tasks`, `add_comment`, `search_tasks`, `get_task_details`, `get_team_members`, `get_task_statistics`, `generate_task_report`). It never runs SQL.
- The chat shows a "saved to database" receipt card only for function results that returned `ok: true`. The model is also instructed never to claim success without that result.
- Hindi, English and Hinglish input are converted to an English title and description; the original words are stored in `tasks.original_instruction`.
- Every AI function call is logged in `ai_action_logs`; conversations (including voice transcripts) are stored in `chat_conversations` / `chat_messages`.
- If Gemini Live cannot connect (unsupported browser, network, quota), the mic falls back to the browser's Web Speech API, which feeds the same text pipeline. Without any microphone, typing works everywhere.

**When Gemini is busy or unavailable:** Snoopy tries `GEMINI_TEXT_MODEL` first, then each model in `GEMINI_FALLBACK_MODELS` (default `gemini-3.5-flash-lite`). A model that fails is skipped for 3 minutes. If no Gemini model answers, or no key is set, **Snoopy's built-in agent** (`server/ai/local-agent.js`, `LOCAL_AGENT=1`) handles the request. It understands common English and Hinglish commands: create/assign tasks (asking only for missing details), status changes, deadlines, priorities, reassigning, bulk assignment, deletion with confirmation, lists (pending, overdue, due tomorrow), workload and reports. It runs through the same secure functions. The chat header shows "Built-in mode" when it is answering.

**Changing models:** set `GEMINI_TEXT_MODEL` / `GEMINI_LIVE_MODEL` in the environment. The defaults (`gemini-3.8-flash`, `gemini-3.8-live`) were the current stable models in Google's documentation in November 2026. Check https://ai.google.dev/gemini-api/docs/models before deploying.

## 6. Roles, teams & security

| | Administrator | Coordinator | Team Lead | Team Member |
|---|---|---|---|---|
| See tasks | all | all | their team(s) | assigned to or created by them |
| Create / assign / edit / delete tasks | anyone | anyone | members of their team(s) | create for themselves only if enabled in Settings |
| Change status, comment, attach files | ✔ | ✔ | their team's tasks | their own tasks |
| Team Members page | manage people, teams and titles | view everyone | view their team | – |
| Reports | whole organisation | whole organisation | their team(s) | own tasks |
| Settings, approve sign-ups, add people | ✔ | – | – | – |

**Teams and titles** are managed by administrators on **Team Members**: click **New team**, then use the **⋮** menu on any person to *Make Administrator*, *Make Coordinator*, *Make Team Lead of …*, *Make Team Member*, or *Add to / Remove from* a team. A person can belong to several teams and a team can have several leads. Safeguards: you can't change your own title, there is always at least one administrator, and a lead whose team is deleted becomes a Team Member. Snoopy follows the same rules: a team lead's assistant only sees and assigns to their own team.

Security features: role- and team-scoped access checked in the service layer for every channel (web, API, Snoopy text and voice), bcrypt password hashing, admin approval for self sign-ups, one-time hashed password-reset tokens, MySQL-backed sessions (HttpOnly, SameSite=Lax, Secure behind HTTPS), CSRF tokens on every write, rate limits on sign-up and password-reset requests, role checks in the service layer (the AI goes through the same checks), helmet security headers + CSP, private attachment storage with an extension allow-list, CSV formula-injection protection, and soft-delete with a one-hour undo.

## 6. Acceptance test

1. Add a team member **Rahul** with an email address (Team → Add member).
2. Click the floating **✦** button → tap the **mic** → say:
   *"Rahul ko ek task assign karo ki Friday tak IoT house project ki wiring aur testing complete karni hai."*
3. Expected:
   - A receipt card appears: **Complete IoT House Project Wiring and Testing**, assigned to Rahul, deadline = the coming Friday, priority Medium, status Pending, and the email result.
   - Rahul receives the "New Task" email (see Settings → Recent emails).
   - The dashboard counters and lists update immediately, and Activity Log shows "created … via AI voice".
4. Completion: say or type *"Mark the IoT house wiring task as completed"*, or tick it in All Tasks / drag it to Completed on the Task Board. The creator is notified and completion emails are logged.

## 7. Troubleshooting

| Symptom | Fix |
|---|---|
| "Database connection failed" | Check `DB_HOST/NAME/USER/PASS`; on Hostinger the host is usually `localhost`. |
| /setup says "Schema imported ✗" | Import `database/schema.sql` or run `npm run db:init`. |
| Emails show `failed` in Settings → Recent emails | Check `MAIL_*`; for port 465 use `MAIL_SECURE=1`, for 587 use `MAIL_SECURE=0`. |
| Chat header says "Built-in mode" | Gemini is unreachable or no key is set; Snoopy's built-in agent is answering. Check `GEMINI_API_KEY` and the server log (`[gemini 503]` means Google's model is overloaded – it recovers by itself). |
| Reset email never arrives | Check Settings → Recent emails; fix `MAIL_*`. An admin can also set a new password from Team Members. |
| Mic does nothing | The site must be on HTTPS; allow microphone permission in the browser. |
| Logged out after every request | Set `TRUST_PROXY=1` behind Hostinger's HTTPS proxy, and set `SESSION_SECRET`. |
