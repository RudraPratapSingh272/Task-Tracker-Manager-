# Task Tracker

AI-powered task management for teams. Speak or type in **English, Hindi or Hinglish**: Snoopy, the AI assistant built on Google Gemini and Gemini Live, creates, assigns, updates and reports on tasks in the MySQL database, then emails the team automatically.

- **Stack:** Node.js (Express) + plain HTML/CSS/JS (Bootstrap 5, Chart.js) + MySQL. No front-end build step.
- **Pages:** Login, Dashboard, All Tasks, My Tasks, Create/Edit Task, Task detail, Task Board (drag and drop), Schedule, Team Members, Reports & Analytics, Notifications, Activity Log, Settings, Team Members (teams & titles), Profile.
- **AI:** Gemini function calling (13 tools), automatic fallback to a backup model, and Snoopy's built-in agent when Gemini is unavailable. Gemini Live real-time voice uses server-issued ephemeral tokens, with a Web Speech API fallback and typing always available.
- **Accounts & roles:** username/password sign-in, self sign-up with admin approval, forgot-password email links; titles Administrator, Coordinator, Team Lead and Team Member; teams with team leads who manage their own team's work.
- **Categories:** Content Creation, Hardware, Software, 3D Design, General, Testing, Inventory, Others (editable in Settings).
- **Automation:** assignment, reassignment and completion emails; deadline reminders; overdue alerts; daily and weekly summaries; in-app notifications; full activity history; undo.

```bash
npm install
cp .env.example .env   # fill in DB, SMTP, Gemini, SESSION_SECRET
npm run db:init
npm start              # open http://localhost:3000/setup
```

See **[INSTALL.md](INSTALL.md)** for Vercel and Hostinger deployment, cron jobs, the AI architecture, security and the acceptance test.
