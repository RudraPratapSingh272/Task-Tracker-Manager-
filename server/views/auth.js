import { config } from '../config.js';
import { esc } from '../util.js';
import { head, logoUrl } from './layout.js';

const HERO = {
  login: {
    h1: 'Manage work by simply having a conversation.',
    p: 'Speak or type in English, Hindi or Hinglish. Snoopy, your AI assistant, creates, assigns and tracks tasks – and emails your team automatically.',
    feats: [
      ['mic-fill', 'Real-time voice assistant', 'Just say what needs to be done – Snoopy creates and assigns the task.'],
      ['kanban', 'Dashboard, Task Board &amp; Schedule', 'Every view updates the moment a task changes.'],
      ['envelope-check', 'Automatic emails &amp; reminders', 'Assignments, completions, deadlines and overdue alerts.'],
    ],
  },
  register: {
    h1: 'Join your team on the Smart Task Manager.',
    p: 'Create your account to see the tasks assigned to you, update progress, and talk to Snoopy in English, Hindi or Hinglish.',
    feats: [
      ['shield-check', 'Approved by your administrator', 'Your account becomes active once an administrator approves it.'],
      ['key', 'Secure sign-in', 'Encrypted passwords, and a reset link by email if you forget yours.'],
      ['bell', 'Stay on top of deadlines', 'Get reminders and updates in the app and by email.'],
    ],
  },
};

/** Shared two-column auth layout (sign-in and create-account pages). */
function authShell({ title, mode, body }) {
  const brand = esc(config.app.name);
  const h = HERO[mode];
  return `${head(title)}
<body>
<div class="auth-page">
  <section class="auth-hero">
    <div class="d-flex align-items-center gap-2 position-relative" style="z-index:1">
      <img src="${logoUrl()}" alt="" width="44" height="44" style="border-radius:50%"><strong class="fs-5">${brand}</strong>
    </div>
    <div class="position-relative" style="z-index:1;max-width:520px">
      <h1>${h.h1}</h1>
      <p class="text-white-50 mt-3 mb-4">${h.p}</p>
      ${h.feats.map(([i, t, d]) => `<div class="feat"><i class="bi bi-${i}"></i><div><strong class="text-white">${t}</strong><br>${d}</div></div>`).join('')}
    </div>
    <small class="text-white-50 position-relative" style="z-index:1">© ${new Date().getFullYear()} ${brand}</small>
  </section>
  <section class="auth-form">
    <div class="auth-card">
      <div class="d-lg-none text-center mb-4"><img src="${logoUrl()}" alt="${brand}" width="56" height="56" style="border-radius:50%"></div>
      ${body}
    </div>
  </section>
</div>
<script>document.querySelectorAll('[data-pw-toggle]').forEach((b)=>b.onclick=()=>{const p=document.getElementById(b.dataset.pwToggle);p.type=p.type==='password'?'text':'password';b.firstElementChild.className='bi bi-'+(p.type==='password'?'eye':'eye-slash');});</script>
</body></html>`;
}

const alerts = (error, notice, info = null) =>
  (info ? `<div class="alert alert-info py-2" role="status"><i class="bi bi-info-circle me-1"></i>${esc(info)}</div>` : '') +
  (error ? `<div class="alert alert-danger py-2" role="alert"><i class="bi bi-exclamation-circle me-1"></i>${esc(error)}</div>` : '')
  + (notice ? `<div class="alert alert-success py-2" role="status"><i class="bi bi-check-circle me-1"></i>${esc(notice)}</div>` : '');

export function loginPage({ csrf, error = null, notice = null, info = null, username = '', allowSignup = false }) {
  return authShell({
    title: 'Sign in', mode: 'login',
    body: `<h2 class="fw-bold mb-1">Welcome back</h2>
      <p class="text-secondary mb-4">Sign in to your Smart Task Manager</p>
      ${alerts(error, notice, info)}
      <form method="post" action="/login" novalidate>
        <input type="hidden" name="_csrf" value="${esc(csrf)}">
        <div class="mb-3"><label class="form-label" for="username">Username or email</label>
          <input class="form-control form-control-lg" id="username" name="username" required autofocus autocomplete="username" value="${esc(username)}"></div>
        <div class="mb-4"><div class="d-flex justify-content-between align-items-baseline"><label class="form-label" for="password">Password</label>
          <a href="/forgot-password" class="small fw-semibold">Forgot password?</a></div>
          <div class="input-group"><input class="form-control form-control-lg" type="password" id="password" name="password" required autocomplete="current-password">
          <button class="btn btn-light border" type="button" data-pw-toggle="password" aria-label="Show password"><i class="bi bi-eye"></i></button></div></div>
        <button class="btn btn-primary btn-lg w-100" type="submit">Sign in</button>
      </form>
      ${allowSignup ? '<p class="text-center mt-4 mb-0">Don&rsquo;t have an account? <a href="/register" class="fw-semibold">Create account</a></p>' : ''}
`,
  });
}

export function registerPage({ csrf, error = null, values = {}, done = null }) {
  const v = (k) => esc(values[k] || '');
  const body = done
    ? `<div class="text-center">
        <div class="stat-icon tone-green mx-auto mb-3" style="width:64px;height:64px;font-size:1.8rem"><i class="bi bi-check2-circle"></i></div>
        <h2 class="fw-bold mb-2">Account created</h2>
        <p class="text-secondary">${esc(done)}</p>
        <a class="btn btn-primary btn-lg w-100 mt-2" href="/login">Back to sign in</a></div>`
    : `<h2 class="fw-bold mb-1">Create your account</h2>
      <p class="text-secondary mb-4">For ${esc(config.app.name)} team members</p>
      ${alerts(error, null)}
      <form method="post" action="/register" novalidate>
        <input type="hidden" name="_csrf" value="${esc(csrf)}">
        <div class="mb-3"><label class="form-label" for="name">Full name</label>
          <input class="form-control" id="name" name="name" required autocomplete="name" value="${v('name')}"></div>
        <div class="row g-3 mb-3">
          <div class="col-sm-6"><label class="form-label" for="username">Username</label>
            <input class="form-control" id="username" name="username" required autocomplete="username" value="${v('username')}"></div>
          <div class="col-sm-6"><label class="form-label" for="designation">Role / designation</label>
            <input class="form-control" id="designation" name="designation" value="${v('designation')}"></div>
        </div>
        <div class="mb-3"><label class="form-label" for="email">Work email</label>
          <input class="form-control" type="email" id="email" name="email" required autocomplete="email" value="${v('email')}"></div>
        <div class="row g-3 mb-4">
          <div class="col-sm-6"><label class="form-label" for="password">Password</label>
            <div class="input-group"><input class="form-control" type="password" id="password" name="password" required minlength="8" autocomplete="new-password" placeholder="8+ characters">
            <button class="btn btn-light border" type="button" data-pw-toggle="password" aria-label="Show password"><i class="bi bi-eye"></i></button></div></div>
          <div class="col-sm-6"><label class="form-label" for="confirm">Confirm password</label>
            <input class="form-control" type="password" id="confirm" name="confirm" required minlength="8" autocomplete="new-password"></div>
        </div>
        <button class="btn btn-primary btn-lg w-100" type="submit">Create account</button>
      </form>
      <p class="text-center mt-4 mb-0">Already have an account? <a href="/login" class="fw-semibold">Sign in</a></p>`;
  return authShell({ title: 'Create account', mode: 'register', body });
}

export function setupPage({ csrf, checks, dbError, schemaOk, error = null, values = {} }) {
  const rows = Object.entries(checks).map(([label, ok]) =>
    `<li class="list-group-item d-flex justify-content-between">${esc(label)}<i class="bi bi-${ok ? 'check-circle-fill text-success' : 'x-circle-fill text-danger'}"></i></li>`).join('');
  return `${head('Setup')}
<body><div class="container py-5" style="max-width:560px">
  <div class="text-center mb-4"><img src="${logoUrl()}" width="56" height="56" alt="" style="border-radius:50%"><h3 class="fw-bold mt-3">${esc(config.app.name)} – First-time setup</h3></div>
  <div class="card mb-4"><div class="card-header">System check</div><ul class="list-group list-group-flush">${rows}</ul>
    ${dbError ? `<div class="card-body small text-danger">${esc(dbError)}</div>` : ''}</div>
  ${schemaOk ? `<div class="card"><div class="card-header">Create the administrator account</div><div class="card-body">
    ${error ? `<div class="alert alert-danger py-2">${esc(error)}</div>` : ''}
    <form method="post" action="/setup">
      <input type="hidden" name="_csrf" value="${esc(csrf)}">
      <div class="mb-3"><label class="form-label">Full name</label><input class="form-control" name="name" required value="${esc(values.name || '')}"></div>
      <div class="mb-3"><label class="form-label">Username</label><input class="form-control" name="username" required value="${esc(values.username || 'admin')}"></div>
      <div class="mb-3"><label class="form-label">Email <span class="text-muted fw-normal">(optional, for notifications)</span></label><input class="form-control" type="email" name="email" value="${esc(values.email || '')}"></div>
      <div class="mb-4"><label class="form-label">Password (min 8 characters)</label><input class="form-control" type="password" name="password" required minlength="8"></div>
      <button class="btn btn-primary w-100">Create admin &amp; sign in</button>
    </form></div></div>`
    : '<div class="alert alert-warning">Import <code>database/schema.sql</code> into your MySQL database (phpMyAdmin → Import) or run <code>npm run db:init</code>, then reload this page.</div>'}
</div></body></html>`;
}

/** Simple centred card used for the password-reset screens. */
function smallAuthPage(title, body) {
  const brand = esc(config.app.name);
  return `${head(title)}
<body>
<div class="container py-5" style="max-width:460px">
  <div class="text-center mb-4"><a href="/login"><img src="${logoUrl()}" width="56" height="56" alt="${brand}" style="border-radius:50%"></a></div>
  <div class="card"><div class="card-body p-4">${body}</div></div>
  <p class="text-center mt-4"><a href="/login" class="fw-semibold"><i class="bi bi-arrow-left me-1"></i>Back to sign in</a></p>
</div>
<script>document.querySelectorAll('[data-pw-toggle]').forEach((b)=>b.onclick=()=>{const p=document.getElementById(b.dataset.pwToggle);p.type=p.type==='password'?'text':'password';b.firstElementChild.className='bi bi-'+(p.type==='password'?'eye':'eye-slash');});</script>
</body></html>`;
}

export function forgotPage({ csrf, error = null, sent = false, email = '' }) {
  return smallAuthPage('Forgot password', sent
    ? `<div class="text-center">
        <div class="stat-icon tone-blue mx-auto mb-3" style="width:60px;height:60px;font-size:1.6rem"><i class="bi bi-envelope-check"></i></div>
        <h4 class="fw-bold mb-2">Check your email</h4>
        <p class="text-secondary mb-0">If an account exists for <strong>${esc(email)}</strong>, we've sent a link to reset your password. The link is valid for 1 hour.</p>
        <p class="text-secondary small mt-3 mb-0">No email? Check spam, or ask your administrator to reset your password from Team Members.</p></div>`
    : `<h4 class="fw-bold mb-1">Forgot your password?</h4>
      <p class="text-secondary mb-4">Enter the email address on your account and we'll send you a link to set a new password.</p>
      ${alerts(error, null)}
      <form method="post" action="/forgot-password" novalidate>
        <input type="hidden" name="_csrf" value="${esc(csrf)}">
        <div class="mb-4"><label class="form-label" for="email">Email address</label>
          <input class="form-control form-control-lg" type="email" id="email" name="email" required autofocus autocomplete="email" value="${esc(email)}"></div>
        <button class="btn btn-primary btn-lg w-100" type="submit">Send reset link</button>
      </form>`);
}

export function resetPage({ csrf, token, error = null, invalid = false, done = false }) {
  if (invalid) {
    return smallAuthPage('Reset password', `<div class="text-center">
      <div class="stat-icon tone-red mx-auto mb-3" style="width:60px;height:60px;font-size:1.6rem"><i class="bi bi-link-45deg"></i></div>
      <h4 class="fw-bold mb-2">This link has expired</h4>
      <p class="text-secondary">Password reset links work once and expire after 1 hour.</p>
      <a class="btn btn-primary w-100" href="/forgot-password">Send a new link</a></div>`);
  }
  if (done) {
    return smallAuthPage('Password updated', `<div class="text-center">
      <div class="stat-icon tone-green mx-auto mb-3" style="width:60px;height:60px;font-size:1.6rem"><i class="bi bi-check2-circle"></i></div>
      <h4 class="fw-bold mb-2">Password updated</h4>
      <p class="text-secondary">You can now sign in with your new password.</p>
      <a class="btn btn-primary w-100" href="/login">Sign in</a></div>`);
  }
  return smallAuthPage('Reset password', `<h4 class="fw-bold mb-1">Set a new password</h4>
      <p class="text-secondary mb-4">Choose a password with at least 8 characters.</p>
      ${alerts(error, null)}
      <form method="post" action="/reset-password" novalidate>
        <input type="hidden" name="_csrf" value="${esc(csrf)}">
        <input type="hidden" name="token" value="${esc(token)}">
        <div class="mb-3"><label class="form-label" for="password">New password</label>
          <div class="input-group"><input class="form-control form-control-lg" type="password" id="password" name="password" required minlength="8" autofocus autocomplete="new-password">
          <button class="btn btn-light border" type="button" data-pw-toggle="password" aria-label="Show password"><i class="bi bi-eye"></i></button></div></div>
        <div class="mb-4"><label class="form-label" for="confirm">Confirm new password</label>
          <input class="form-control form-control-lg" type="password" id="confirm" name="confirm" required minlength="8" autocomplete="new-password"></div>
        <button class="btn btn-primary btn-lg w-100" type="submit">Update password</button>
      </form>`);
}
