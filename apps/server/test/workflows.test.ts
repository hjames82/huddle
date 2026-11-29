import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { FastifyInstance } from 'fastify';
import { WORKFLOW_TEMPLATES, definitionProblems, nextScheduleRun, regexProblem, renderTemplate, validateFormValues, WORKFLOW_LIMITS, type WorkflowDefinition } from '@huddle/shared';
import { one, pool, q } from '../src/db';
import { setup, signup, workspaceWith, Client } from './helpers';
import { settleTaps } from '../src/lib/apps/taps';
import { processDueRuns, settleWorkflows, startRun } from '../src/lib/workflows/engine';
import { runWorkflowJobs } from '../src/lib/workflows';
import { matchesMessage } from '../src/lib/workflows/triggers';
import { DefinitionSchema } from '../src/lib/workflows/schema';
import { parse } from '../src/lib/validate';

let app: FastifyInstance;

// A local "other tool" for HTTP request steps.
interface Hit {
  method: string;
  path: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}
let hits: Hit[] = [];
let respond: (h: Hit) => { status?: number; body?: unknown } = () => ({ status: 200, body: { ok: true } });
let server: http.Server;
let base = '';

beforeAll(async () => {
  app = await setup();
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const h = { method: req.method ?? '', path: req.url ?? '', headers: req.headers, body };
      hits.push(h);
      const r = respond(h);
      res.writeHead(r.status ?? 200, { 'content-type': 'application/json' });
      res.end(r.body === undefined ? '' : JSON.stringify(r.body));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
afterAll(async () => {
  server.close();
  await settle();
  await app.close();
  await pool.end();
});
beforeEach(() => {
  hits = [];
  respond = () => ({ status: 200, body: { ok: true } });
  process.env.APP_URL_ALLOW_HOSTS = '127.0.0.1';
});

/** Let taps publish events, workflows run, and the events those runs cause settle too. */
async function settle() {
  for (let i = 0; i < 6; i++) {
    await settleTaps();
    await settleWorkflows();
  }
}

async function channel(c: Client, w: string, name: string) {
  return (await c.ok('GET', `/w/${w}/channels`)).channels.find((x: any) => x.name === name);
}
async function messages(c: Client, w: string, cid: string) {
  return (await c.ok('GET', `/w/${w}/channels/${cid}/messages`)).messages as any[];
}
async function create(c: Client, w: string, definition: WorkflowDefinition, name = 'Test flow') {
  return (await c.ok('POST', `/w/${w}/workflows`, { name, definition })).workflow;
}
async function publish(c: Client, w: string, id: string) {
  return c.ok('POST', `/w/${w}/workflows/${id}/publish`);
}
async function build(c: Client, w: string, definition: WorkflowDefinition, name = 'Test flow') {
  const wf = await create(c, w, definition, name);
  const p = await publish(c, w, wf.id);
  return { ...p.workflow, webhookUrl: p.webhookUrl as string | null };
}
async function runs(c: Client, w: string, id: string) {
  return (await c.ok('GET', `/w/${w}/workflows/${id}/runs`)).runs as any[];
}
async function runDetail(c: Client, w: string, rid: string) {
  return (await c.ok('GET', `/w/${w}/workflows/runs/${rid}`)).run;
}
async function botDm(w: string, userId: string) {
  const bot = await one(`SELECT bot_user_id FROM apps WHERE workspace_id=$1 AND system_kind='workflows'`, [w]);
  const ch = await one(`SELECT c.id FROM channels c WHERE c.workspace_id=$1 AND c.kind='dm' AND c.dm_key=$2`, [w, [userId, bot.bot_user_id].sort().join(',')]);
  return ch?.id as string | undefined;
}
const shortcut = (steps: any[]): WorkflowDefinition => ({ trigger: { type: 'shortcut', channelId: null }, steps });

// =================================================================== shared logic

describe('shared helpers', () => {
  it('renders variables (mentions in text, raw ids elsewhere, JSON-escaped in bodies)', () => {
    const u = '11111111-2222-4333-8444-555555555555';
    const ctx = { trigger: { user: u, text: 'say "hi"' }, steps: { a: { n: 3, body: { deep: { x: 'y' } } } } };
    const types = new Map([['trigger.user', 'user' as const]]);
    expect(renderTemplate('Hi {{trigger.user}}!', ctx, types, 'text')).toBe(`Hi <@${u}>!`);
    expect(renderTemplate('{{ trigger.user }}', ctx, types, 'raw')).toBe(u);
    expect(renderTemplate('{"t":"{{trigger.text}}"}', ctx, types, 'json')).toBe('{"t":"say \\"hi\\""}');
    expect(renderTemplate('{{steps.a.body.deep.x}} {{steps.a.n}} {{nope.x}} {{trigger.__proto__}}', ctx)).toBe('y 3  ');
  });

  it('validates forms and definitions', () => {
    const v = validateFormValues(
      [
        { id: 'a', label: 'A', type: 'short_text', required: true },
        { id: 'n', label: 'N', type: 'number', min: 1, max: 5 },
        { id: 's', label: 'S', type: 'select', options: ['x', 'y'] },
        { id: 'm', label: 'M', type: 'multi_select', options: ['x', 'y'] },
        { id: 'd', label: 'D', type: 'date' },
      ],
      { a: '', n: 9, s: 'z', m: ['x', 'q'], d: '2026-02-30x' },
    );
    expect(v.ok).toBe(false);
    expect(Object.keys(v.errors).sort()).toEqual(['a', 'd', 'm', 'n', 's']);
    expect(definitionProblems({ trigger: { type: 'member_joined' }, steps: [] }).map((p) => p.message)).toEqual(['Choose the channel the trigger listens in', 'Add at least one step']);
    const bad = definitionProblems(shortcut([{ id: 'a', type: 'send_dm', userId: '{{trigger.user}}', text: '{{steps.later.x}}' }, { id: 'later', type: 'delay', amount: 1, unit: 'minutes' }]));
    expect(bad[0].message).toMatch(/isn’t available at this step/);
    expect(regexProblem('(a+)+$')).toMatch(/Nested/);
    expect(regexProblem('deploy (api|web)')).toBeNull();
  });

  it('templates are valid definitions that only need channels chosen', () => {
    for (const t of WORKFLOW_TEMPLATES) {
      expect(() => parse(DefinitionSchema, t.definition), t.id).not.toThrow();
      for (const p of definitionProblems(t.definition)) expect(p.message, t.id).toMatch(/channel/i);
    }
  });

  it('computes schedules in the workspace time zone (DST aware)', () => {
    // 09:30 on weekdays in New York; from Friday 2026-03-06 15:00 UTC the next is Monday 03-09 (EDT, UTC-4).
    const next = nextScheduleRun({ frequency: 'weekdays', time: '09:30' }, 'America/New_York', new Date('2026-03-06T15:00:00Z'));
    expect(next?.toISOString()).toBe('2026-03-09T13:30:00.000Z');
    const winter = nextScheduleRun({ frequency: 'daily', time: '09:30' }, 'America/New_York', new Date('2026-03-06T15:00:00Z'));
    expect(winter?.toISOString()).toBe('2026-03-07T14:30:00.000Z');
    expect(nextScheduleRun({ frequency: 'monthly', time: '08:00', dayOfMonth: 31 }, 'UTC', new Date('2026-02-01T00:00:00Z'))?.toISOString()).toBe('2026-02-28T08:00:00.000Z');
    expect(nextScheduleRun({ frequency: 'weekly', time: '17:00', weekday: 5 }, 'Europe/Berlin', new Date('2026-07-01T00:00:00Z'))?.toISOString()).toBe('2026-07-03T15:00:00.000Z');
  });

  it('runs regexes with a time limit', () => {
    expect(matchesMessage({ mode: 'regex', pattern: 'deploy (api|web)' }, 'please DEPLOY api now')).toBe(true);
    expect(matchesMessage({ mode: 'contains', pattern: 'Deploy' }, 'please deploy')).toBe(true);
    expect(matchesMessage({ mode: 'contains', pattern: 'Deploy', caseSensitive: true }, 'please deploy')).toBe(false);
    // Catastrophic backtracking that slips past the static check is cut off by the VM timeout.
    const t = Date.now();
    expect(matchesMessage({ mode: 'regex', pattern: '^(\\w|\\d)*$' }, `${'a1'.repeat(25)}!`)).toBe(false);
    expect(Date.now() - t).toBeLessThan(1000);
  });
});

// =================================================================== building & permissions

describe('permissions', () => {
  it('guests can’t build; whoCanCreateWorkflows limits members; other workspaces see nothing', async () => {
    const owner = await signup(app, 'own@wfperm.test');
    const bob = await signup(app, 'bob@wfperm.test');
    const guest = await signup(app, 'guest@wfperm.test');
    const w = await workspaceWith(app, owner, [bob]);
    const gen = await channel(owner, w, 'general');
    const { invite } = await owner.ok('POST', `/w/${w}/invites`, { role: 'guest', channelIds: [gen.id] });
    await guest.ok('POST', `/invites/${invite.token}/accept`);

    const def = shortcut([{ id: 'hi', type: 'send_message', channelId: gen.id, text: 'hi' }]);
    expect((await guest.req('POST', `/w/${w}/workflows`, { name: 'x', definition: def })).status).toBe(403);
    expect((await guest.ok('GET', `/w/${w}/workflows`)).canCreate).toBe(false);
    const wf = await create(bob, w, def);
    await owner.ok('PATCH', `/w/${w}`, { settings: { whoCanCreateWorkflows: 'admins' } });
    expect((await bob.req('POST', `/w/${w}/workflows`, { name: 'x' })).status).toBe(403);
    expect((await bob.req('POST', `/w/${w}/workflows/${wf.id}/publish`)).status).toBe(404); // can't edit any more
    await owner.ok('PATCH', `/w/${w}`, { settings: { whoCanCreateWorkflows: 'everyone' } });

    // Another workspace: nothing is visible or runnable.
    const eve = await signup(app, 'eve@wfperm.test');
    const w2 = await workspaceWith(app, eve);
    expect((await eve.req('GET', `/w/${w2}/workflows/${wf.id}`)).status).toBe(404);
    expect((await eve.req('GET', `/w/${w}/workflows/${wf.id}`)).status).toBe(404);
    expect((await eve.req('POST', `/w/${w2}/workflows/${wf.id}/run`, { channelId: (await channel(eve, w2, 'general')).id })).status).toBe(404);
    expect((await eve.ok('GET', `/w/${w2}/admin/workflows`)).workflows).toHaveLength(0);
    // Members who aren't editors can't read the definition.
    expect((await guest.req('GET', `/w/${w}/workflows/${wf.id}`)).status).toBe(404);
  });

  it('a publisher can’t make a workflow post where they can’t', async () => {
    const owner = await signup(app, 'own@wfpub.test');
    const bob = await signup(app, 'bob@wfpub.test');
    const w = await workspaceWith(app, owner, [bob]);
    const secret = (await owner.ok('POST', `/w/${w}/channels`, { name: 'secret', kind: 'private' })).channel;
    const news = (await owner.ok('POST', `/w/${w}/channels`, { name: 'news', kind: 'public' })).channel;
    await owner.ok('PATCH', `/w/${w}/channels/${news.id}`, { postingPolicy: 'admins' });
    const intoSecret = await create(bob, w, shortcut([{ id: 'x', type: 'send_message', channelId: secret.id, text: 'leak' }]));
    const r = await bob.req('POST', `/w/${w}/workflows/${intoSecret.id}/publish`);
    expect(r.status).toBe(403);
    const intoNews = await create(bob, w, shortcut([{ id: 'x', type: 'send_message', channelId: news.id, text: 'hi' }]));
    expect((await bob.req('POST', `/w/${w}/workflows/${intoNews.id}/publish`)).body.message).toMatch(/can’t post/);

    // A channel named by a variable is checked when the run gets there (the run acts as the publisher).
    const gen = await channel(owner, w, 'general');
    const viaVar = await build(bob, w, {
      trigger: { type: 'webhook', variables: [{ name: 'ch', type: 'text', required: true }] },
      steps: [{ id: 'x', type: 'send_message', channelId: '{{trigger.ch}}', text: 'via var' }],
    });
    const hook = viaVar.webhookUrl!.replace(/^https?:\/\/[^/]+/, '');
    await app.inject({ method: 'POST', url: hook, payload: { ch: secret.id } });
    await settle();
    const [failed] = await runs(bob, w, viaVar.id);
    expect(failed.status).toBe('failed');
    expect(failed.error).toMatch(/can’t see that channel/);
    expect((await messages(owner, w, secret.id)).some((m) => m.body === 'via var')).toBe(false);
    // …and in a channel they can post in, it works; once they leave it, it stops.
    await app.inject({ method: 'POST', url: hook, payload: { ch: gen.id } });
    await settle();
    expect((await messages(owner, w, gen.id)).some((m) => m.body === 'via var')).toBe(true);
    const priv = (await bob.ok('POST', `/w/${w}/channels`, { name: 'bobs', kind: 'private' })).channel;
    await app.inject({ method: 'POST', url: hook, payload: { ch: priv.id } });
    await settle();
    expect((await messages(bob, w, priv.id)).filter((m) => m.body === 'via var')).toHaveLength(1);
    await bob.ok('POST', `/w/${w}/channels/${priv.id}/members`, { userIds: [owner.userId] });
    await bob.ok('POST', `/w/${w}/channels/${priv.id}/leave`);
    await app.inject({ method: 'POST', url: hook, payload: { ch: priv.id } });
    await settle();
    expect((await messages(owner, w, priv.id)).filter((m) => m.body === 'via var')).toHaveLength(1);
  });
});

// =================================================================== engine

describe('engine', () => {
  it('runs steps in order with variables, branches and the workflow identity', async () => {
    const owner = await signup(app, 'own@wfeng.test');
    const w = await workspaceWith(app, owner);
    const gen = await channel(owner, w, 'general');
    const wf = await build(owner, w, shortcut([
      { id: 'first', type: 'send_message', channelId: '{{trigger.channel}}', text: 'Hello {{trigger.user}} from {{workflow.name}}' },
      {
        id: 'check',
        type: 'branch',
        left: '{{trigger.user}}',
        op: 'equals',
        right: owner.userId,
        then: [{ id: 'yes', type: 'send_message', channelId: gen.id, text: 'yes branch', threadId: '{{steps.first.message}}' }],
        else: [{ id: 'no', type: 'send_message', channelId: gen.id, text: 'no branch' }],
      },
      { id: 'last', type: 'send_dm', userId: '{{trigger.user}}', text: 'done' },
    ]), 'Greeter');
    // Not added to the channel yet: the shortcut isn't offered there.
    expect((await owner.ok('GET', `/w/${w}/workflows/shortcuts?channelId=${gen.id}`)).shortcuts).toHaveLength(0);
    await owner.ok('POST', `/w/${w}/workflows/${wf.id}/channels`, { channelId: gen.id });
    expect((await owner.ok('GET', `/w/${w}/workflows/shortcuts?channelId=${gen.id}`)).shortcuts.map((s: any) => s.name)).toEqual(['Greeter']);

    const res = await owner.ok('POST', `/w/${w}/workflows/${wf.id}/run`, { channelId: gen.id });
    expect(res.run.status).toBe('succeeded');
    const msgs = await messages(owner, w, gen.id);
    const hello = msgs.find((m) => m.body.startsWith('Hello'));
    expect(hello.body).toBe(`Hello <@${owner.userId}> from Greeter`);
    expect(hello.app).toMatchObject({ name: 'Workflows', username: 'Greeter' });
    expect(msgs.some((m) => m.body === 'no branch')).toBe(false);
    const thread = await owner.ok('GET', `/w/${w}/messages/${hello.id}/thread`);
    expect(thread.replies.map((r: any) => r.body)).toEqual(['yes branch']);
    const detail = await runDetail(owner, w, res.run.id);
    expect(detail.steps.map((s: any) => `${s.stepId}:${s.status}`)).toEqual(['first:succeeded', 'check:succeeded', 'yes:succeeded', 'last:succeeded']);
    expect(detail.steps[1].output).toMatchObject({ result: true, arm: 'then' });
    const dm = await botDm(w, owner.userId);
    expect((await messages(owner, w, dm!)).map((m) => m.body)).toContain('done');
    // The system app is not listed among apps.
    expect((await owner.ok('GET', `/w/${w}/apps`)).apps).toHaveLength(0);
    expect((await owner.ok('GET', `/w/${w}/admin/apps`)).apps).toHaveLength(0);
  });

  it('delays survive a restart; stale leases are picked up again; steps are not repeated', async () => {
    const owner = await signup(app, 'own@wfdelay.test');
    const w = await workspaceWith(app, owner);
    const gen = await channel(owner, w, 'general');
    const wf = await build(owner, w, shortcut([
      { id: 'before', type: 'send_message', channelId: gen.id, text: 'before' },
      { id: 'wait', type: 'delay', amount: 5, unit: 'minutes' },
      { id: 'after', type: 'send_message', channelId: gen.id, text: 'after' },
    ]));
    await owner.ok('POST', `/w/${w}/workflows/${wf.id}/channels`, { channelId: gen.id });
    const { run } = await owner.ok('POST', `/w/${w}/workflows/${wf.id}/run`, { channelId: gen.id });
    expect(run.status).toBe('waiting');
    expect(run.waitingFor).toMatchObject({ kind: 'delay', stepId: 'wait' });
    expect(new Date(run.waitingFor.resumeAt).getTime()).toBeGreaterThan(Date.now() + 4 * 60_000);
    expect(await processDueRuns()).toBe(0); // not due yet
    // "Restart": nothing in memory survives; the database says it's due.
    await q(`UPDATE workflow_runs SET resume_at = now() - interval '1 second' WHERE id=$1`, [run.id]);
    await runWorkflowJobs();
    await settle();
    expect((await runDetail(owner, w, run.id)).status).toBe('succeeded');
    expect((await messages(owner, w, gen.id)).filter((m) => ['before', 'after'].includes(m.body)).map((m) => m.body)).toEqual(['before', 'after']);

    // A run an instance claimed and then lost (crash): the lease runs out and it is processed — without repeating finished steps.
    const second = await owner.ok('POST', `/w/${w}/workflows/${wf.id}/run`, { channelId: gen.id });
    await q(`UPDATE workflow_runs SET status='running', locked_until = now() - interval '1 second', waiting=NULL, resume_at=NULL,
               stack = jsonb_set(stack, '{0,index}', '2') WHERE id=$1`, [second.run.id]);
    await q(`UPDATE workflow_run_steps SET status='succeeded' WHERE run_id=$1 AND step_id='wait'`, [second.run.id]);
    await runWorkflowJobs();
    expect((await runDetail(owner, w, second.run.id)).status).toBe('succeeded');
    expect((await messages(owner, w, gen.id)).filter((m) => m.body === 'before')).toHaveLength(2);
    expect((await messages(owner, w, gen.id)).filter((m) => m.body === 'after')).toHaveLength(2);
  });

  it('approval: only the approver decides, once, and the run branches on it', async () => {
    const owner = await signup(app, 'own@wfappr.test');
    const bob = await signup(app, 'bob@wfappr.test');
    const w = await workspaceWith(app, owner, [bob]);
    const gen = await channel(owner, w, 'general');
    const wf = await build(owner, w, shortcut([
      {
        id: 'ask',
        type: 'approval',
        approverId: bob.userId,
        text: '{{trigger.user}} wants a new laptop',
        then: [{ id: 'ok', type: 'send_message', channelId: gen.id, text: 'approved by {{steps.ask.decidedBy}}' }],
        else: [{ id: 'nope', type: 'send_message', channelId: gen.id, text: 'denied' }],
      },
    ]));
    await owner.ok('POST', `/w/${w}/workflows/${wf.id}/channels`, { channelId: gen.id });
    const { run } = await owner.ok('POST', `/w/${w}/workflows/${wf.id}/run`, { channelId: gen.id });
    expect(run.waitingFor).toMatchObject({ kind: 'approval', userId: bob.userId });
    const dm = await botDm(w, bob.userId);
    const [req] = await messages(bob, w, dm!);
    expect(req.blocks.find((b: any) => b.type === 'actions').elements.map((e: any) => e.text)).toEqual(['Approve', 'Deny']);
    // The requester can't approve their own request (they can't even see the DM).
    expect((await owner.req('POST', `/w/${w}/apps/actions`, { messageId: req.id, actionId: 'wf_approve' })).status).toBe(404);
    expect((await bob.ok('POST', `/w/${w}/apps/actions`, { messageId: req.id, actionId: 'wf_approve' })).ok).toBe(true);
    await settle();
    expect((await runDetail(owner, w, run.id)).status).toBe('succeeded');
    expect((await messages(owner, w, gen.id)).map((m) => m.body)).toContain(`approved by <@${bob.userId}>`);
    const updated = (await messages(bob, w, dm!))[0];
    expect(updated.blocks.some((b: any) => b.type === 'actions')).toBe(false);
    expect(updated.body).toMatch(/Approved by/);
    // Deciding again does nothing.
    expect((await bob.ok('POST', `/w/${w}/apps/actions`, { messageId: req.id, actionId: 'wf_deny' }).catch(() => ({ ok: false }))).ok).toBe(false);
  });

  it('forms: the person who used the shortcut fills it in; answers become variables; channel forms collect from anyone', async () => {
    const owner = await signup(app, 'own@wfform.test');
    const bob = await signup(app, 'bob@wfform.test');
    const w = await workspaceWith(app, owner, [bob]);
    const gen = await channel(owner, w, 'general');
    const wf = await build(owner, w, shortcut([
      { id: 'f', type: 'form', title: 'Incident', audience: 'person', userId: '{{trigger.user}}', postResponses: 'none', fields: [
        { id: 'title', label: 'Title', type: 'short_text', required: true },
        { id: 'sev', label: 'Severity', type: 'select', required: true, options: ['SEV1', 'SEV2'] },
        { id: 'owner', label: 'Owner', type: 'user' },
      ] },
      { id: 'post', type: 'send_message', channelId: gen.id, text: '{{steps.f.sev}}: {{steps.f.title}} (owner {{steps.f.owner}}, by {{steps.f.submitter}})' },
    ]));
    await owner.ok('POST', `/w/${w}/workflows/${wf.id}/channels`, { channelId: gen.id });
    const res = await bob.ok('POST', `/w/${w}/workflows/${wf.id}/run`, { channelId: gen.id });
    expect(res.run.status).toBe('waiting');
    expect(res.form.fields.map((f: any) => f.id)).toEqual(['title', 'sev', 'owner']);
    expect(await botDm(w, bob.userId)).toBeUndefined(); // shown right away, no DM
    expect((await bob.ok('GET', `/w/${w}/workflows/forms`)).forms).toHaveLength(1);
    // Someone else can't answer it.
    expect((await owner.req('POST', `/w/${w}/workflows/forms/${res.run.id}/f`, { values: { title: 'x', sev: 'SEV1' } })).status).toBe(403);
    expect((await bob.req('POST', `/w/${w}/workflows/forms/${res.run.id}/f`, { values: { title: '', sev: 'SEV9' } })).status).toBe(400);
    expect((await bob.req('POST', `/w/${w}/workflows/forms/${res.run.id}/f`, { values: { title: 'DB down', sev: 'SEV1', owner: '00000000-0000-4000-8000-000000000000' } })).body.message).toMatch(/Owner/);
    await bob.ok('POST', `/w/${w}/workflows/forms/${res.run.id}/f`, { values: { title: 'DB down', sev: 'SEV1', owner: owner.userId } });
    await settle();
    expect((await messages(owner, w, gen.id)).map((m) => m.body)).toContain(`SEV1: DB down (owner <@${owner.userId}>, by <@${bob.userId}>)`);
    expect((await bob.req('POST', `/w/${w}/workflows/forms/${res.run.id}/f`, { values: { title: 'again', sev: 'SEV1' } })).status).toBe(409);

    // Channel form (standup): posted with a button; anyone in the channel answers; answers go in the thread.
    const standup = await build(owner, w, shortcut([
      { id: 'su', type: 'form', title: 'Standup', audience: 'channel', channelId: gen.id, prompt: 'Standup time', postResponses: 'thread', fields: [{ id: 'today', label: 'Today', type: 'long_text', required: true }] },
    ]), 'Standup');
    await owner.ok('POST', `/w/${w}/workflows/${standup.id}/channels`, { channelId: gen.id });
    const s = await owner.ok('POST', `/w/${w}/workflows/${standup.id}/run`, { channelId: gen.id });
    expect(s.run.status).toBe('succeeded');
    const prompt = (await messages(bob, w, gen.id)).find((m) => m.body.startsWith('Standup time'));
    const click = await bob.ok('POST', `/w/${w}/apps/actions`, { messageId: prompt.id, actionId: 'wf_form' });
    expect(click.workflowForm).toMatchObject({ title: 'Standup', runId: s.run.id, stepId: 'su' });
    await bob.ok('POST', `/w/${w}/workflows/forms/${s.run.id}/su`, { values: { today: 'Ship workflows' } });
    await owner.ok('POST', `/w/${w}/workflows/forms/${s.run.id}/su`, { values: { today: 'Review' } });
    await bob.ok('POST', `/w/${w}/workflows/forms/${s.run.id}/su`, { values: { today: 'Ship workflows v2' } }); // edits the same reply
    const replies = (await bob.ok('GET', `/w/${w}/messages/${prompt.id}/thread`)).replies.map((r: any) => r.body);
    expect(replies).toHaveLength(2);
    expect(replies[0]).toMatch(/Ship workflows v2/);
    expect((await bob.ok('GET', `/w/${w}/workflows/forms/${s.run.id}/su`)).form.previous).toEqual({ today: 'Ship workflows v2' });
  });

  it('other steps: add to channel, reaction, topic, reminder, action item', async () => {
    const owner = await signup(app, 'own@wfsteps.test');
    const bob = await signup(app, 'bob@wfsteps.test');
    const w = await workspaceWith(app, owner, [bob]);
    const gen = await channel(owner, w, 'general');
    const team = (await owner.ok('POST', `/w/${w}/channels`, { name: 'team', kind: 'private' })).channel;
    const wf = await build(owner, w, {
      trigger: { type: 'webhook', variables: [{ name: 'who', type: 'user', required: true }] },
      steps: [
        { id: 'add', type: 'add_to_channel', channelId: team.id, userId: '{{trigger.who}}' },
        { id: 'post', type: 'send_message', channelId: gen.id, text: 'hello {{trigger.who}}' },
        { id: 'react', type: 'add_reaction', messageId: '{{steps.post.message}}', emoji: '🎉' },
        { id: 'topic', type: 'set_topic', channelId: team.id, topic: 'Welcome {{trigger.who}}' },
        { id: 'rem', type: 'reminder', userId: '{{trigger.who}}', text: 'Read the handbook', amount: 2, unit: 'days' },
        { id: 'todo', type: 'action_item', channelId: gen.id, text: 'Set up a laptop for {{trigger.who}}', assigneeIds: owner.userId, dueInDays: 3 },
      ],
    });
    const r = await app.inject({ method: 'POST', url: wf.webhookUrl!.replace(/^https?:\/\/[^/]+/, ''), payload: { who: 'bob@wfsteps.test' } });
    expect(r.statusCode).toBe(202);
    await settle();
    const [run] = await runs(owner, w, wf.id);
    expect(run.status, run.error).toBe('succeeded');
    expect((await owner.ok('GET', `/w/${w}/channels/${team.id}/members`)).userIds).toContain(bob.userId);
    const posted = (await messages(owner, w, gen.id)).find((m) => m.body === `hello <@${bob.userId}>`);
    expect(posted.reactions.map((x: any) => x.emoji)).toEqual(['🎉']);
    expect((await owner.ok('GET', `/w/${w}/channels/${team.id}`)).channel.topic).toBe(`Welcome ${bob.userId}`);
    const rem = (await bob.ok('GET', `/w/${w}/reminders`)).reminders;
    expect(rem.map((x: any) => x.text)).toContain('Read the handbook');
    const todo = (await messages(owner, w, gen.id)).find((m) => m.body.startsWith('Set up a laptop'));
    expect(todo.intent).toMatchObject({ kind: 'action' });
    expect((await owner.ok('GET', `/w/${w}/actions/assigned`)).items.length).toBeGreaterThan(0);
  });

  it('test runs use the draft, as the editor; only editors can test', async () => {
    const owner = await signup(app, 'own@wftest.test');
    const bob = await signup(app, 'bob@wftest.test');
    const w = await workspaceWith(app, owner, [bob]);
    const gen = await channel(owner, w, 'general');
    const wf = await build(owner, w, shortcut([{ id: 'x', type: 'send_message', channelId: gen.id, text: 'v1' }]));
    await owner.ok('PATCH', `/w/${w}/workflows/${wf.id}`, { draft: shortcut([{ id: 'x', type: 'send_message', channelId: gen.id, text: 'draft v2 by {{trigger.user}}' }]) });
    const t = await owner.ok('POST', `/w/${w}/workflows/${wf.id}/test`, { channelId: gen.id });
    expect(t.run).toMatchObject({ status: 'succeeded', test: true });
    expect((await messages(owner, w, gen.id)).map((m) => m.body)).toContain(`draft v2 by <@${owner.userId}>`);
    expect((await bob.req('POST', `/w/${w}/workflows/${wf.id}/test`, { channelId: gen.id })).status).toBe(404);
    // The published version is unchanged until publish.
    expect((await owner.ok('GET', `/w/${w}/workflows/${wf.id}`)).workflow).toMatchObject({ publishedVersion: 1, hasUnpublishedChanges: true });
  });

  it('several runners at once never process a run twice (FOR UPDATE SKIP LOCKED)', async () => {
    const owner = await signup(app, 'own@wfconc.test');
    const w = await workspaceWith(app, owner);
    const gen = await channel(owner, w, 'general');
    const wf = await build(owner, w, { trigger: { type: 'webhook', variables: [{ name: 'n', type: 'number' }] }, steps: [{ id: 'x', type: 'send_message', channelId: gen.id, text: 'run {{trigger.n}}' }] });
    const row = await one(`SELECT * FROM workflows WHERE id=$1`, [wf.id]);
    for (let i = 0; i < 12; i++) await startRun({ workflow: row, definition: row.published, version: 1, actorId: owner.userId, triggerType: 'webhook', trigger: { n: i }, triggeredBy: null, inline: true });
    const processed = await Promise.all([processDueRuns(5), processDueRuns(5), processDueRuns(5), processDueRuns(5)]);
    expect(processed.reduce((a, b) => a + b, 0)).toBe(12);
    const bodies = (await messages(owner, w, gen.id)).map((m) => m.body).filter((b) => b.startsWith('run '));
    expect(bodies).toHaveLength(12);
    expect(new Set(bodies).size).toBe(12);
  });

  it('limits runs per minute per workflow', async () => {
    const owner = await signup(app, 'own@wfrate.test');
    const w = await workspaceWith(app, owner);
    const gen = await channel(owner, w, 'general');
    const wf = await build(owner, w, { trigger: { type: 'webhook', variables: [] }, steps: [{ id: 'x', type: 'send_message', channelId: gen.id, text: 'tick' }] });
    const row = await one(`SELECT * FROM workflows WHERE id=$1`, [wf.id]);
    for (let i = 0; i < WORKFLOW_LIMITS.maxRunsPerMinute; i++)
      await startRun({ workflow: row, definition: row.published, version: 1, actorId: owner.userId, triggerType: 'webhook', trigger: {}, triggeredBy: null, inline: true });
    const r = await app.inject({ method: 'POST', url: wf.webhookUrl!.replace(/^https?:\/\/[^/]+/, ''), payload: {} });
    expect(r.statusCode).toBe(429);
    await q(`UPDATE workflow_runs SET status='cancelled' WHERE workflow_id=$1`, [wf.id]);
  });
});

// =================================================================== triggers

describe('triggers', () => {
  it('welcome new members (template): someone added to the channel gets a DM', async () => {
    const owner = await signup(app, 'own@wfjoin.test');
    const bob = await signup(app, 'bob@wfjoin.test');
    const w = await workspaceWith(app, owner, [bob]);
    const lounge = (await owner.ok('POST', `/w/${w}/channels`, { name: 'lounge', kind: 'public' })).channel;
    const { workflow } = await owner.ok('POST', `/w/${w}/workflows`, { name: 'Welcome', templateId: 'welcome' });
    expect((await owner.req('POST', `/w/${w}/workflows/${workflow.id}/publish`)).status).toBe(400); // channel not chosen
    await owner.ok('PATCH', `/w/${w}/workflows/${workflow.id}`, { draft: { ...workflow.draft, trigger: { type: 'member_joined', channelId: lounge.id } } });
    await publish(owner, w, workflow.id);
    await owner.ok('POST', `/w/${w}/channels/${lounge.id}/members`, { userIds: [bob.userId] });
    await settle();
    const dm = await botDm(w, bob.userId);
    expect((await messages(bob, w, dm!))[0].body).toBe(`Welcome to <#${lounge.id}>, <@${bob.userId}>! 👋 Say hi and tell us what you’re working on.`);
    // Joining another channel doesn't trigger it.
    const other = (await owner.ok('POST', `/w/${w}/channels`, { name: 'other', kind: 'public' })).channel;
    await bob.ok('POST', `/w/${w}/channels/${other.id}/join`);
    await settle();
    expect(await messages(bob, w, dm!)).toHaveLength(1);
  });

  it('emoji reaction trigger', async () => {
    const owner = await signup(app, 'own@wfreact.test');
    const w = await workspaceWith(app, owner);
    const gen = await channel(owner, w, 'general');
    await build(owner, w, {
      trigger: { type: 'reaction_added', channelId: gen.id, emoji: '👀' },
      steps: [{ id: 'r', type: 'send_message', channelId: gen.id, text: '{{trigger.user}} is looking at “{{trigger.messageText}}”', threadId: '{{trigger.message}}' }],
    });
    const { message } = await owner.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'bug #12' });
    await owner.ok('POST', `/w/${w}/messages/${message.id}/reactions`, { emoji: '👍' });
    await owner.ok('POST', `/w/${w}/messages/${message.id}/reactions`, { emoji: '👀' });
    await settle();
    const replies = (await owner.ok('GET', `/w/${w}/messages/${message.id}/thread`)).replies;
    expect(replies.map((r: any) => r.body)).toEqual([`<@${owner.userId}> is looking at “bug #12”`]);
  });

  it('keyword trigger with loop protection (its own messages never trigger it)', async () => {
    const owner = await signup(app, 'own@wfkw.test');
    const w = await workspaceWith(app, owner);
    const gen = await channel(owner, w, 'general');
    const wf = await build(owner, w, {
      trigger: { type: 'message_posted', channelId: gen.id, match: { mode: 'regex', pattern: '\\bdeploy\\b' } },
      steps: [{ id: 'echo', type: 'send_message', channelId: gen.id, text: 'Starting deploy for {{trigger.user}}' }],
    });
    await owner.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'please deploy now' });
    await owner.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'redeployment (no match)' });
    await settle();
    expect(await runs(owner, w, wf.id)).toHaveLength(1);
    expect((await messages(owner, w, gen.id)).filter((m) => m.body.startsWith('Starting deploy'))).toHaveLength(1);
    // Publishing refuses slow patterns.
    const slow = await create(owner, w, { trigger: { type: 'message_posted', channelId: gen.id, match: { mode: 'regex', pattern: '(a+)+$' } }, steps: [{ id: 'x', type: 'send_message', channelId: gen.id, text: 'x' }] });
    expect((await owner.req('POST', `/w/${w}/workflows/${slow.id}/publish`)).body.message).toMatch(/Nested/);
  });

  it('chains of workflows stop at the depth limit', async () => {
    const owner = await signup(app, 'own@wfchain.test');
    const w = await workspaceWith(app, owner);
    const gen = await channel(owner, w, 'general');
    // A posts "ping" when it sees "pong"; B posts "pong" when it sees "ping": an infinite ping-pong without the limit.
    const a = await build(owner, w, { trigger: { type: 'message_posted', channelId: gen.id, match: { mode: 'contains', pattern: 'pong' } }, steps: [{ id: 'x', type: 'send_message', channelId: gen.id, text: 'ping' }] }, 'A');
    const b = await build(owner, w, { trigger: { type: 'message_posted', channelId: gen.id, match: { mode: 'contains', pattern: 'ping' } }, steps: [{ id: 'x', type: 'send_message', channelId: gen.id, text: 'pong' }] }, 'B');
    await owner.ok('POST', `/w/${w}/channels/${gen.id}/messages`, { body: 'ping' });
    await settle();
    const total = (await runs(owner, w, a.id)).length + (await runs(owner, w, b.id)).length;
    expect(total).toBe(WORKFLOW_LIMITS.maxDepth + 1);
  });

  it('scheduled trigger fires once per slot, in the workspace time zone', async () => {
    const owner = await signup(app, 'own@wfsched.test');
    const w = await workspaceWith(app, owner);
    const gen = await channel(owner, w, 'general');
    await owner.ok('PATCH', `/w/${w}`, { settings: { workflowsTimezone: 'Asia/Tokyo' } });
    expect((await owner.req('PATCH', `/w/${w}`, { settings: { workflowsTimezone: 'Mars/Base' } })).status).toBe(400);
    const wf = await build(owner, w, { trigger: { type: 'schedule', schedule: { frequency: 'daily', time: '09:00' } }, steps: [{ id: 'x', type: 'send_message', channelId: gen.id, text: 'Good morning ({{trigger.date}})' }] });
    const detail = (await owner.ok('GET', `/w/${w}/workflows/${wf.id}`)).workflow;
    expect(new Date(detail.nextRunAt).getUTCHours()).toBe(0); // 09:00 Tokyo = 00:00 UTC
    await q(`UPDATE workflows SET next_run_at = now() - interval '1 second' WHERE id=$1`, [wf.id]);
    await runWorkflowJobs();
    await runWorkflowJobs();
    await settle();
    expect((await messages(owner, w, gen.id)).filter((m) => m.body.startsWith('Good morning'))).toHaveLength(1);
    const after = (await owner.ok('GET', `/w/${w}/workflows/${wf.id}`)).workflow;
    expect(new Date(after.nextRunAt).getTime()).toBeGreaterThan(Date.now());
    // Turned off: no schedule.
    await owner.ok('POST', `/w/${w}/workflows/${wf.id}/enabled`, { enabled: false });
    expect((await owner.ok('GET', `/w/${w}/workflows/${wf.id}`)).workflow.nextRunAt).toBeNull();
  });

  it('webhook trigger: secret URL, declared variables validated, idempotency', async () => {
    const owner = await signup(app, 'own@wfhook.test');
    const w = await workspaceWith(app, owner);
    const gen = await channel(owner, w, 'general');
    const { workflow } = await owner.ok('POST', `/w/${w}/workflows`, { name: 'Forward', templateId: 'webhook' });
    await owner.ok('PATCH', `/w/${w}/workflows/${workflow.id}`, {
      draft: {
        trigger: { type: 'webhook', variables: [{ name: 'title', type: 'text', required: true }, { name: 'count', type: 'number' }, { name: 'urgent', type: 'boolean' }] },
        steps: [{ id: 'post', type: 'send_message', channelId: gen.id, text: '{{trigger.title}} x{{trigger.count}} urgent={{trigger.urgent}}' }],
      },
    });
    const p = await publish(owner, w, workflow.id);
    expect(p.webhookUrl).toMatch(/\/api\/workflows\/hooks\/hdwf_[A-Za-z0-9_-]{43}$/);
    const url = p.webhookUrl.replace(/^https?:\/\/[^/]+/, '');
    const row = await one(`SELECT webhook_token_hash FROM workflows WHERE id=$1`, [workflow.id]);
    expect(row.webhook_token_hash).not.toContain('hdwf_');
    expect((await owner.ok('GET', `/w/${w}/workflows/${workflow.id}`)).workflow.webhookHint).toMatch(/^hdwf_…/);

    const send = (payload: unknown, headers: Record<string, string> = {}, u = url) => app.inject({ method: 'POST', url: u, payload: payload as any, headers });
    expect((await send({ count: 2 })).json()).toMatchObject({ ok: false, error: 'invalid_payload', errors: ['title is required'] });
    expect((await send({ title: 'x', count: 'many' })).json().errors).toEqual(['count must be a number']);
    expect((await send({ title: 'x', urgent: 'maybe' })).statusCode).toBe(400);
    expect((await send({ title: 'x' }, {}, url.replace(/.{4}$/, 'AAAA'))).statusCode).toBe(404);
    const ok = await send({ title: 'Build passed', count: '3', urgent: true, extra: 'ignored' }, { 'idempotency-key': 'evt-1' });
    expect(ok.statusCode).toBe(202);
    expect((await send({ title: 'Build passed', count: '3' }, { 'idempotency-key': 'evt-1' })).json()).toMatchObject({ ok: true, duplicate: true });
    await settle();
    expect((await messages(owner, w, gen.id)).filter((m) => m.body === 'Build passed x3 urgent=true')).toHaveLength(1);
    // Regenerating the URL kills the old one.
    const regen = await owner.ok('POST', `/w/${w}/workflows/${workflow.id}/webhook`);
    expect((await send({ title: 'x' })).statusCode).toBe(404);
    expect((await send({ title: 'new url' }, {}, regen.webhookUrl.replace(/^https?:\/\/[^/]+/, ''))).statusCode).toBe(202);
  });

  it('app events trigger (channel_created via onAppEvent)', async () => {
    const owner = await signup(app, 'own@wfevt.test');
    const w = await workspaceWith(app, owner);
    const gen = await channel(owner, w, 'general');
    await build(owner, w, { trigger: { type: 'app_event', eventType: 'channel_created' }, steps: [{ id: 'x', type: 'send_message', channelId: gen.id, text: 'New channel {{trigger.channel}} by {{trigger.user}}' }] });
    const c = (await owner.ok('POST', `/w/${w}/channels`, { name: 'fresh', kind: 'public' })).channel;
    await owner.ok('POST', `/w/${w}/channels`, { name: 'hidden', kind: 'private' }); // private: not visible to the event
    await settle();
    expect((await messages(owner, w, gen.id)).filter((m) => m.body.startsWith('New channel')).map((m) => m.body)).toEqual([`New channel <#${c.id}> by <@${owner.userId}>`]);
  });
});

// =================================================================== HTTP request step

describe('HTTP request step', () => {
  it('sends secret headers (write-only), uses the JSON reply as variables', async () => {
    const owner = await signup(app, 'own@wfhttp.test');
    const w = await workspaceWith(app, owner);
    const gen = await channel(owner, w, 'general');
    respond = () => ({ status: 200, body: { ticket: { id: 'T-42', url: 'https://tracker.example/T-42' } } });
    const wf = await create(owner, w, shortcut([
      { id: 'call', type: 'http', method: 'POST', url: `${base}/tickets`, headers: [{ name: 'Authorization', secret: true, newValue: 'Bearer s3cr3t-token' }, { name: 'X-User', value: '{{trigger.user}}' }], body: '{"title":"From {{workflow.name}}","by":"{{trigger.user}}"}' },
      { id: 'post', type: 'send_message', channelId: gen.id, text: 'Ticket {{steps.call.body.ticket.id}} ({{steps.call.status}})' },
    ]));
    const header = wf.draft.steps[0].headers[0];
    expect(header).toEqual({ name: 'Authorization', secret: true, hasValue: true });
    expect(JSON.stringify(wf)).not.toContain('s3cr3t');
    const sealed = await one(`SELECT sealed, hint FROM workflow_secrets WHERE workflow_id=$1`, [wf.id]);
    expect(sealed.sealed).not.toContain('s3cr3t');
    // Saving again without a new value keeps the stored secret.
    await owner.ok('PATCH', `/w/${w}/workflows/${wf.id}`, { draft: (await owner.ok('GET', `/w/${w}/workflows/${wf.id}`)).workflow.draft });
    await publish(owner, w, wf.id);
    await owner.ok('POST', `/w/${w}/workflows/${wf.id}/channels`, { channelId: gen.id });
    const { run } = await owner.ok('POST', `/w/${w}/workflows/${wf.id}/run`, { channelId: gen.id });
    expect(run.status, run.error).toBe('succeeded');
    expect(hits).toHaveLength(1);
    expect(hits[0].headers.authorization).toBe('Bearer s3cr3t-token');
    expect(hits[0].headers['x-user']).toBe(owner.userId);
    expect(JSON.parse(hits[0].body)).toEqual({ title: 'From Test flow', by: owner.userId });
    expect((await messages(owner, w, gen.id)).map((m) => m.body)).toContain('Ticket T-42 (200)');
    // The run log never shows the secret.
    expect(JSON.stringify(await runDetail(owner, w, run.id))).not.toContain('s3cr3t');
  });

  it('retries 5xx with backoff, then fails; a failed run can be retried', async () => {
    const owner = await signup(app, 'own@wfretry.test');
    const w = await workspaceWith(app, owner);
    const gen = await channel(owner, w, 'general');
    respond = () => ({ status: 503, body: { error: 'down' } });
    const wf = await build(owner, w, shortcut([{ id: 'call', type: 'http', method: 'GET', url: `${base}/flaky`, headers: [] }, { id: 'after', type: 'send_message', channelId: gen.id, text: 'got through' }]));
    await owner.ok('POST', `/w/${w}/workflows/${wf.id}/channels`, { channelId: gen.id });
    const { run } = await owner.ok('POST', `/w/${w}/workflows/${wf.id}/run`, { channelId: gen.id });
    expect(run.status).toBe('waiting');
    expect(run.waitingFor.kind).toBe('retry');
    for (let i = 0; i < 2; i++) {
      await q(`UPDATE workflow_runs SET resume_at = now() - interval '1 second' WHERE id=$1`, [run.id]);
      await processDueRuns();
    }
    let d = await runDetail(owner, w, run.id);
    expect(d.status).toBe('failed');
    expect(d.steps[0]).toMatchObject({ stepId: 'call', status: 'failed', attempts: 3 });
    expect(d.error).toMatch(/503 \(after 3 attempts\)/);
    expect(hits).toHaveLength(3);
    respond = () => ({ status: 200, body: {} });
    await owner.ok('POST', `/w/${w}/workflows/runs/${run.id}/retry`);
    await settle();
    d = await runDetail(owner, w, run.id);
    expect(d.status).toBe('succeeded');
    expect((await messages(owner, w, gen.id)).map((m) => m.body)).toContain('got through');
  });

  it('blocks private, loopback and metadata addresses (SSRF)', async () => {
    delete process.env.APP_URL_ALLOW_HOSTS;
    const owner = await signup(app, 'own@wfssrf.test');
    const w = await workspaceWith(app, owner);
    const gen = await channel(owner, w, 'general');
    const wf = await build(owner, w, { trigger: { type: 'webhook', variables: [{ name: 'url', type: 'text', required: true }] }, steps: [{ id: 'call', type: 'http', method: 'GET', url: '{{trigger.url}}', headers: [] }] });
    const hook = wf.webhookUrl!.replace(/^https?:\/\/[^/]+/, '');
    const bad = [`${base}/x`, 'http://169.254.169.254/latest/meta-data', 'http://10.0.0.5/', 'http://[::1]/', 'http://localhost/', 'file:///etc/passwd', 'http://user:pw@example.com/', 'http://example.com:22/'];
    for (const url of bad) expect((await app.inject({ method: 'POST', url: hook, payload: { url } })).statusCode).toBe(202);
    await settle();
    const all = await runs(owner, w, wf.id);
    expect(all).toHaveLength(bad.length);
    for (const r of all) {
      expect(r.status).toBe('failed');
      expect(r.error).toMatch(/not allowed|valid URL|http:\/\/ or https:\/\/|user name/);
    }
    void gen;
    expect(hits).toHaveLength(0);
  });
});

// =================================================================== admin

describe('admin', () => {
  it('lists every workflow with owner, trigger, last run and failures; can turn one off; audit log', async () => {
    const owner = await signup(app, 'own@wfadm.test');
    const bob = await signup(app, 'bob@wfadm.test');
    const w = await workspaceWith(app, owner, [bob]);
    const gen = await channel(owner, w, 'general');
    const wf = await build(bob, w, { trigger: { type: 'webhook', variables: [] }, steps: [{ id: 'x', type: 'send_message', channelId: gen.id, text: 'hi' }] }, 'Bob’s hook');
    const url = wf.webhookUrl!.replace(/^https?:\/\/[^/]+/, '');
    await app.inject({ method: 'POST', url, payload: {} });
    await settle();
    expect((await bob.req('GET', `/w/${w}/admin/workflows`)).status).toBe(403);
    const [row] = (await owner.ok('GET', `/w/${w}/admin/workflows`)).workflows;
    expect(row).toMatchObject({ name: 'Bob’s hook', ownerName: 'bob', triggerType: 'webhook', published: true, runs7d: 1, failures7d: 0, lastRunStatus: 'succeeded' });
    await owner.ok('PATCH', `/w/${w}/admin/workflows/${wf.id}`, { disabled: true });
    expect((await app.inject({ method: 'POST', url, payload: {} })).statusCode).toBe(404);
    expect((await bob.req('POST', `/w/${w}/workflows/${wf.id}/enabled`, { enabled: true })).status).toBe(403);
    const audit = (await owner.ok('GET', `/w/${w}/audit-log`)).entries.map((e: any) => e.action);
    expect(audit).toEqual(expect.arrayContaining(['workflow.created', 'workflow.published', 'workflow.admin_disabled']));
  });
});
