/** Demo data: `pnpm seed` creates an "Acme" workspace with a few people and messages. */
import { pool, one, q } from './db';
import { migrate } from './migrate';
import { hashPassword } from './lib/auth';
import { addWorkspaceMember } from './lib/tenant';
import { DEFAULT_WORKSPACE_SETTINGS } from '@huddle/shared';

await migrate();
const pw = await hashPassword('password123');
const people = [
  ['ada@acme.test', 'Ada Lovelace', 'owner'],
  ['grace@acme.test', 'Grace Hopper', 'admin'],
  ['linus@acme.test', 'Linus Torvalds', 'member'],
  ['guest@partner.test', 'Pat Partner', 'guest'],
] as const;
const ids: string[] = [];
for (const [email, name] of people) {
  const u = await one(
    `INSERT INTO users (email, password_hash, display_name, email_verified_at) VALUES ($1,$2,$3,now())
     ON CONFLICT (email) DO UPDATE SET display_name=EXCLUDED.display_name RETURNING id`,
    [email, pw, name],
  );
  ids.push(u.id);
}
// platform: Ada runs this install (Platform console at /platform).
await q(`UPDATE users SET is_platform_admin=true WHERE email='ada@acme.test'`);
let ws = await one(`SELECT * FROM workspaces WHERE slug='acme'`);
if (!ws) {
  ws = await one(`INSERT INTO workspaces (slug, name, created_by, settings) VALUES ('acme','Acme Inc',$1,$2) RETURNING *`, [ids[0], DEFAULT_WORKSPACE_SETTINGS]);
  await q(
    `INSERT INTO channels (workspace_id, name, kind, is_default, created_by, description) VALUES
     ($1,'general','public',true,$2,'Announcements and work for the whole team'),
     ($1,'random','public',true,$2,'Non-work banter'),
     ($1,'engineering','public',false,$2,'Build things'),
     ($1,'leadership','private',false,$2,'Private planning')`,
    [ws.id, ids[0]],
  );
  const eng = await one(`SELECT id FROM channels WHERE workspace_id=$1 AND name='engineering'`, [ws.id]);
  for (let i = 0; i < people.length; i++) await addWorkspaceMember(pool, ws.id, ids[i], people[i][2], [eng.id]);
  for (const u of ids.slice(0, 3)) await q(`INSERT INTO channel_members (channel_id,user_id,workspace_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [eng.id, u, ws.id]);
  const gen = await one(`SELECT id FROM channels WHERE workspace_id=$1 AND name='general'`, [ws.id]);
  const lines: [number, string][] = [
    [0, 'Welcome to **Huddle**, everyone! 🎉'],
    [1, `Thanks <@${ids[0]}> — I set up #engineering for build talk.`],
    [2, 'Ship it. https://example.com/release-notes'],
  ];
  for (const [who, body] of lines) {
    await q(`INSERT INTO messages (workspace_id, channel_id, user_id, body, mentions) VALUES ($1,$2,$3,$4,$5)`, [
      ws.id, gen.id, ids[who], body, body.includes('<@') ? [ids[0]] : [],
    ]);
  }
}
console.log('Seeded. Sign in as ada@acme.test / password123 (owner, platform admin), grace@acme.test (admin), linus@acme.test, guest@partner.test');
await pool.end();
