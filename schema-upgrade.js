/**
 * Small, idempotent schema upgrades for databases created by an older
 * schema.sql. Runs at server start-up and from `npm run db:init`.
 */
import { q, qVal } from './db.js';

async function hasColumn(table, column) {
  return !!(await qVal('SELECT 1 FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?', [table, column]));
}

export async function ensureSchema() {
  if (!(await qVal("SELECT 1 FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'users'"))) return; // not installed yet
  if (!(await hasColumn('users', 'signup_pending'))) {
    await q("ALTER TABLE users ADD COLUMN signup_pending TINYINT(1) NOT NULL DEFAULT 0 COMMENT 'Self-registered, awaiting admin approval' AFTER is_active");
    console.log('[schema] added users.signup_pending');
  }
  await q(`CREATE TABLE IF NOT EXISTS password_resets (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT, user_id INT UNSIGNED NOT NULL, token_hash CHAR(64) NOT NULL,
    expires_at DATETIME NOT NULL, used_at DATETIME NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id), UNIQUE KEY uq_reset_token (token_hash), KEY idx_reset_user (user_id),
    CONSTRAINT fk_reset_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  // Roles: admin / coordinator / lead / member
  const roleType = await qVal("SELECT COLUMN_TYPE FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'users' AND column_name = 'role'");
  if (roleType && !String(roleType).includes('coordinator')) {
    await q("ALTER TABLE users MODIFY role ENUM('admin','coordinator','lead','member') NOT NULL DEFAULT 'member'");
    console.log('[schema] users.role now supports coordinator and lead');
  }
  await q(`CREATE TABLE IF NOT EXISTS teams (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT, name VARCHAR(80) NOT NULL, color VARCHAR(7) NOT NULL DEFAULT '#2563eb',
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (id), UNIQUE KEY uq_teams_name (name)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  await q(`CREATE TABLE IF NOT EXISTS team_members (
    team_id INT UNSIGNED NOT NULL, user_id INT UNSIGNED NOT NULL, is_lead TINYINT(1) NOT NULL DEFAULT 0,
    added_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (team_id, user_id), KEY idx_tm_user (user_id),
    CONSTRAINT fk_tm_team FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE,
    CONSTRAINT fk_tm_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  // Google sign-in was removed – drop any stored Google settings.
  await q("DELETE FROM settings WHERE name LIKE 'google\\_%'");
  await q("INSERT IGNORE INTO settings (name, value) VALUES ('allow_signup', '1'), ('signup_requires_approval', '1')");
}
