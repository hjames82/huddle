import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app';
import { migrate } from '../src/migrate';
import { pool } from '../src/db';
import { setMailer, type Mail } from '../src/lib/mailer';
import { resetRateLimits } from '../src/lib/ratelimit';

/** Emails "sent" during tests (newest last). */
export const mailbox: Mail[] = [];

export async function setup() {
  setMailer({ async send(m) { mailbox.push(m); } });
  resetRateLimits();
  await migrate();
  await pool.query(`TRUNCATE users, workspaces RESTART IDENTITY CASCADE`);
  return buildApp();
}

export class Client {
  token = '';
  userId = '';
  constructor(private app: FastifyInstance) {}
  async req(method: string, url: string, body?: unknown) {
    const res = await this.app.inject({
      method: method as any,
      url: `/api${url}`,
      payload: body as any,
      headers: this.token ? { authorization: `Bearer ${this.token}` } : {},
    });
    return { status: res.statusCode, body: res.body ? (() => { try { return res.json(); } catch { return res.body; } })() : undefined };
  }
  async ok(method: string, url: string, body?: unknown) {
    const r = await this.req(method, url, body);
    if (r.status >= 300) throw new Error(`${method} ${url} -> ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  }
}

export async function signup(app: FastifyInstance, email: string, name = email.split('@')[0]) {
  const c = new Client(app);
  const r = await c.ok('POST', '/auth/register', { email, password: 'password123', displayName: name });
  c.token = r.token;
  c.userId = r.user.id;
  return c;
}

/** Owner creates a workspace and invites `others` as members. */
export async function workspaceWith(app: FastifyInstance, owner: Client, others: Client[] = [], role = 'member') {
  const { workspace } = await owner.ok('POST', '/workspaces', { name: 'Acme' });
  for (const o of others) {
    const { invite } = await owner.ok('POST', `/w/${workspace.id}/invites`, { role });
    await o.ok('POST', `/invites/${invite.token}/accept`);
  }
  return workspace.id as string;
}
