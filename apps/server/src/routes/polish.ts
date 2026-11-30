import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { OnboardingState, OnboardingStepId } from '@huddle/shared';
import { one, q } from '../db';
import { parse } from '../lib/validate';
import { emailConfigured } from '../lib/runtimeConfig';
import type { Tenant } from '../lib/tenant';

const STEPS = ['invite', 'channel', 'email', 'mobile', 'today'] as const satisfies readonly OnboardingStepId[];
/** The checklist is for getting a new workspace going; older workspaces never see it. */
const ELIGIBLE_DAYS = 30;

async function onboardingState(t: Tenant): Promise<OnboardingState> {
  const w = t.workspace.id;
  const [row, facts] = await Promise.all([
    one<{ ticked: string[]; dismissed_at: string | null }>(`SELECT ticked, dismissed_at FROM onboarding_checklists WHERE workspace_id=$1 AND user_id=$2`, [w, t.userId]),
    one<{ young: boolean; people: number; invites: number; channels: number; devices: number }>(
      `SELECT
         (ws.created_at > now() - make_interval(days => $3)) AS young,
         (SELECT count(*)::int FROM workspace_members wm JOIN users u ON u.id = wm.user_id
           WHERE wm.workspace_id=$1 AND NOT u.is_bot AND wm.user_id <> $2) AS people,
         (SELECT count(*)::int FROM invites i WHERE i.workspace_id=$1 AND i.revoked_at IS NULL) AS invites,
         (SELECT count(*)::int FROM channels c WHERE c.workspace_id=$1 AND c.kind IN ('public','private')
           AND c.created_at > ws.created_at + interval '1 minute') AS channels,
         (SELECT count(*)::int FROM push_devices d WHERE d.user_id=$2 AND d.platform IN ('ios','android')) AS devices
       FROM workspaces ws WHERE ws.id=$1`,
      [w, t.userId, ELIGIBLE_DAYS],
    ),
  ]);
  const done = new Set<OnboardingStepId>((row?.ticked ?? []).filter((s): s is OnboardingStepId => (STEPS as readonly string[]).includes(s)));
  if (facts) {
    if (facts.people > 0 || facts.invites > 0) done.add('invite');
    if (facts.channels > 0) done.add('channel');
    if (facts.devices > 0) done.add('mobile');
  }
  if (emailConfigured()) done.add('email');
  return {
    done: STEPS.filter((s) => done.has(s)),
    dismissed: !!row?.dismissed_at,
    eligible: t.role === 'owner' && !!facts?.young,
  };
}

/** polish: the first-run checklist for new workspace owners (under /w/:wid). */
export async function polishRoutes(app: FastifyInstance) {
  app.get('/onboarding', async (req) => ({ onboarding: await onboardingState(req.tenant) }));

  /** Tick (or untick) a step, or dismiss / bring back the checklist. Only for yourself. */
  app.post('/onboarding', async (req) => {
    const t = req.tenant;
    const b = parse(
      z.object({ step: z.enum(STEPS).optional(), done: z.boolean().default(true), dismissed: z.boolean().optional() }).strict(),
      req.body,
    );
    await q(
      `INSERT INTO onboarding_checklists (workspace_id, user_id, ticked, dismissed_at)
       VALUES ($1, $2, CASE WHEN $3::text IS NOT NULL AND $4 THEN ARRAY[$3::text] ELSE '{}' END, CASE WHEN $5 THEN now() END)
       ON CONFLICT (workspace_id, user_id) DO UPDATE SET
         ticked = CASE
           WHEN $3::text IS NULL THEN onboarding_checklists.ticked
           WHEN $4 THEN (SELECT array_agg(DISTINCT x) FROM unnest(onboarding_checklists.ticked || ARRAY[$3::text]) x)
           ELSE array_remove(onboarding_checklists.ticked, $3::text) END,
         dismissed_at = CASE WHEN $6::boolean IS NULL THEN onboarding_checklists.dismissed_at WHEN $6 THEN now() ELSE NULL END,
         updated_at = now()`,
      [t.workspace.id, t.userId, b.step ?? null, b.done, b.dismissed === true, b.dismissed ?? null],
    );
    return { onboarding: await onboardingState(t) };
  });
}
