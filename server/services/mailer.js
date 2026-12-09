import nodemailer from 'nodemailer';
import { config } from '../config.js';
import { q, qVal } from '../db.js';
import { esc, isEmail } from '../util.js';

let transport = null;
function getTransport() {
  if (!transport) {
    transport = nodemailer.createTransport({
      host: config.mail.host,
      port: config.mail.port,
      secure: config.mail.secure,            // true = SSL (465), false = STARTTLS (587)
      auth: { user: config.mail.user, pass: config.mail.pass },
      connectionTimeout: 15000,
      greetingTimeout: 15000,
      socketTimeout: 20000,
    });
  }
  return transport;
}

/**
 * Send one email with duplicate protection and logging.
 * dedupeKey identifies the logical message; if one with the same key was
 * already sent successfully it is skipped.
 * @returns {Promise<{status:'sent'|'failed'|'skipped', error:string|null}>}
 */
export async function sendMail({ to, subject, html, type, dedupeKey, taskId = null, userId = null }) {
  to = String(to || '').trim();
  if (!isEmail(to)) return { status: 'skipped', error: 'Invalid or missing email address' };
  const key = `${dedupeKey}:${to.toLowerCase()}`.slice(0, 191);
  if (await qVal("SELECT 1 FROM email_logs WHERE dedupe_key = ? AND status = 'sent' LIMIT 1", [key])) {
    return { status: 'skipped', error: 'Duplicate – already sent' };
  }

  let status = 'sent';
  let error = null;
  if (!config.mail.enabled) {
    status = 'skipped';
    error = 'Email disabled (MAIL_ENABLED=0)';
  } else {
    try {
      await getTransport().sendMail({
        from: { name: config.mail.fromName, address: config.mail.from },
        to,
        subject,
        html,
        text: html.replace(/<br\s*\/?>|<\/p>|<\/tr>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\n{3,}/g, '\n\n').trim(),
      });
    } catch (e) {
      status = 'failed';
      error = String(e.message || e).slice(0, 500);
    }
  }
  await q('INSERT INTO email_logs (task_id, user_id, type, recipient, subject, dedupe_key, status, error) VALUES (?,?,?,?,?,?,?,?)',
    [taskId, userId, type, to, subject.slice(0, 255), key, status, error]);
  return { status, error };
}

/** Branded HTML email. heading/intro may contain trusted HTML; rows values are escaped. */
export function emailTemplate(heading, intro, rows = {}, ctaUrl = null, ctaLabel = 'View Task') {
  const rowsHtml = Object.entries(rows).map(([label, value]) =>
    `<tr><td style="padding:8px 12px;color:#64748b;font-size:13px;width:140px;vertical-align:top">${esc(label)}</td>` +
    `<td style="padding:8px 12px;color:#0f172a;font-size:14px">${esc(value).replace(/\n/g, '<br>')}</td></tr>`).join('');
  const cta = ctaUrl ? `<p style="margin:24px 0 0"><a href="${esc(ctaUrl)}" style="background:#1d4ed8;color:#fff;text-decoration:none;padding:11px 20px;border-radius:8px;font-weight:600;font-size:14px;display:inline-block">${esc(ctaLabel)}</a></p>` : '';
  const brand = esc(config.app.name);
  return `<!doctype html><html><body style="margin:0;background:#f1f5f9;font-family:Segoe UI,Roboto,Helvetica,Arial,sans-serif">
<table width="100%" cellpadding="0" cellspacing="0" style="padding:24px 12px"><tr><td align="center">
<table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#fff;border-radius:14px;overflow:hidden;border:1px solid #e2e8f0">
<tr><td style="background:#0b1b3f;padding:18px 24px;color:#fff;font-size:18px;font-weight:700">${brand}<span style="color:#60a5fa"> · Tasks</span></td></tr>
<tr><td style="padding:24px">
<h2 style="margin:0 0 8px;color:#0f172a;font-size:20px">${heading}</h2>
<p style="margin:0 0 16px;color:#334155;font-size:14px;line-height:1.6">${intro}</p>
<table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e2e8f0;border-radius:10px;border-collapse:separate">${rowsHtml}</table>
${cta}
</td></tr>
<tr><td style="padding:14px 24px;background:#f8fafc;color:#94a3b8;font-size:12px">This is an automated message from the ${brand} Smart Task Manager.</td></tr>
</table></td></tr></table></body></html>`;
}
