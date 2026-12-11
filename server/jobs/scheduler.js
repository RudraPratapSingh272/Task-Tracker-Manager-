import cron from 'node-cron';
import { config } from '../config.js';
import { setting } from '../db.js';
import { JOBS } from './jobs.js';

let running = false;

/** Runs every job that is due. Safe to call repeatedly – jobs are idempotent. */
export async function runDueJobs(now = new Date()) {
  if (running) return;
  running = true;
  try {
    const hour = Number(now.toLocaleString('en-GB', { hour: '2-digit', hour12: false, timeZone: config.app.tz }));
    const reminderHour = Number(await setting('reminder_hour', '9'));
    if (hour >= reminderHour) {
      for (const name of ['reminders', 'daily', 'weekly']) {
        const r = await JOBS[name]().catch((e) => ({ error: e.message }));
        console.log(`[jobs] ${name}`, JSON.stringify(r));
      }
    }
    if (hour === 3 || process.env.VERCEL === '1') await JOBS.cleanup().catch(() => {});
  } finally {
    running = false;
  }
}

/** In-process scheduler (hourly). Disable with INTERNAL_SCHEDULER=0 if you use external cron only. */
export function startScheduler() {
  cron.schedule('5 * * * *', () => runDueJobs(), { timezone: config.app.tz });
  // Catch up shortly after a (re)start, e.g. when Hostinger restarts the app.
  setTimeout(() => runDueJobs().catch((e) => console.error('[jobs]', e)), 30000);
  console.log('[jobs] internal scheduler started (hourly)');
}
