/**
 * Make an existing account a platform admin (Platform console at /platform):
 *   docker compose exec server node_modules/.bin/tsx apps/server/src/cli/make-platform-admin.ts you@example.com
 * or ./scripts/make-platform-admin.sh you@example.com
 */
import { one, pool, q } from '../db';
import { migrate } from '../migrate';

const email = (process.argv[2] ?? '').trim().toLowerCase();
if (!/^[^@\s]+@[^@\s]+$/.test(email)) {
  console.error('Usage: make-platform-admin <email>');
  process.exit(2);
}
try {
  await migrate();
  const u = await one(`SELECT id, is_platform_admin, disabled_at, is_bot FROM users WHERE email=$1`, [email]);
  if (!u || u.is_bot) {
    console.error(`No account with the email ${email}. Sign up first, then run this again.`);
    process.exitCode = 1;
  } else if (u.is_platform_admin) {
    console.log(`${email} is already a platform admin.`);
  } else {
    await q(`UPDATE users SET is_platform_admin=true, disabled_at=NULL, disabled_reason=NULL WHERE id=$1`, [u.id]);
    await q(
      `INSERT INTO platform_audit_log (actor_id, actor_email, action, target_type, target_id, target_label, metadata)
       VALUES (NULL, NULL, 'platform_admin.granted_by_cli', 'user', $1, $2, $3)`,
      [u.id, email, { reenabled: !!u.disabled_at }],
    );
    console.log(`${email} is now a platform admin${u.disabled_at ? ' (the account was disabled and has been re-enabled)' : ''}. Open /platform in Broken.`);
  }
} finally {
  await pool.end();
}
