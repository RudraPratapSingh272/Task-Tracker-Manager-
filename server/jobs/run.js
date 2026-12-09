/**
 * Run a background job once from the command line (for Hostinger cron jobs):
 *   node server/jobs/run.js reminders|daily|weekly|cleanup|due
 */
import { pool } from '../db.js';
import { JOBS } from './jobs.js';
import { runDueJobs } from './scheduler.js';

const name = process.argv[2] || 'due';
try {
  if (name === 'due') await runDueJobs();
  else if (JOBS[name]) console.log(name, JSON.stringify(await JOBS[name]()));
  else { console.error('Unknown job. Use: reminders | daily | weekly | cleanup | due'); process.exitCode = 1; }
} catch (e) {
  console.error(`[job ${name}]`, e);
  process.exitCode = 1;
} finally {
  await pool.end();
}
