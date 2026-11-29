import { canEditWorkflow, describeTrigger, isAdmin, type WorkflowDefinition, type WorkflowDetail, type WorkflowSummary } from '@huddle/shared';
import { one, q } from '../../db';
import { notFound } from '../errors';
import type { Tenant } from '../tenant';
import { decorateSecrets } from './secrets';

export const WF_SELECT = `
  SELECT w.*, u.display_name AS owner_name,
    COALESCE((SELECT array_agg(c.user_id) FROM workflow_collaborators c WHERE c.workflow_id = w.id), '{}') AS collaborator_ids,
    COALESCE((SELECT array_agg(x.channel_id) FROM workflow_channels x WHERE x.workflow_id = w.id), '{}') AS channel_ids,
    (SELECT row_to_json(r) FROM (SELECT created_at, status FROM workflow_runs WHERE workflow_id = w.id AND NOT is_test ORDER BY created_at DESC LIMIT 1) r) AS last_run
  FROM workflows w LEFT JOIN users u ON u.id = w.owner_id`;

const channelNames = async (wid: string, rows: any[]) => {
  const ids = [...new Set(rows.map((r) => (r.published ?? r.draft)?.trigger?.channelId).filter(Boolean))];
  if (!ids.length) return new Map<string, string>();
  return new Map((await q(`SELECT id, name FROM channels WHERE workspace_id=$1 AND id = ANY($2)`, [wid, ids])).map((c) => [c.id, c.name as string]));
};

export function canEdit(t: Tenant, r: any) {
  return canEditWorkflow(t.role, t.userId, { ownerId: r.owner_id, collaboratorIds: r.collaborator_ids ?? [] }, t.settings);
}

/** Can see the definition and run history: editors, and admins even when building is restricted. */
export function canView(t: Tenant, r: any) {
  return canEdit(t, r) || isAdmin(t.role);
}

export async function toSummaries(t: Tenant, rows: any[]): Promise<WorkflowSummary[]> {
  const names = await channelNames(t.workspace.id, rows);
  return rows.map((r) => {
    const def: WorkflowDefinition = r.published ?? r.draft;
    return {
      id: r.id,
      workspaceId: r.workspace_id,
      name: r.name,
      description: r.description,
      iconEmoji: r.icon_emoji,
      ownerId: r.owner_id,
      ownerName: r.owner_name ?? null,
      collaboratorIds: r.collaborator_ids ?? [],
      triggerType: def.trigger.type,
      triggerSummary: describeTrigger(def.trigger, { channelName: (id) => names.get(id), timezone: t.settings.workflowsTimezone }),
      published: !!r.published,
      publishedVersion: r.published_version,
      publishedAt: r.published_at,
      hasUnpublishedChanges: !r.published || JSON.stringify(r.published) !== JSON.stringify(r.draft),
      enabled: r.enabled,
      adminDisabled: !!r.admin_disabled_at,
      channelIds: r.channel_ids ?? [],
      lastRunAt: r.last_run?.created_at ?? null,
      lastRunStatus: r.last_run?.status ?? null,
      canEdit: canEdit(t, r),
      updatedAt: r.updated_at,
    };
  });
}

export async function toDetail(t: Tenant, r: any): Promise<WorkflowDetail> {
  const [summary] = await toSummaries(t, [r]);
  const versions = await q(
    `SELECT v.version, v.published_at, v.published_by, u.display_name FROM workflow_versions v LEFT JOIN users u ON u.id=v.published_by WHERE v.workflow_id=$1 ORDER BY v.version DESC LIMIT 20`,
    [r.id],
  );
  return {
    ...summary,
    draft: (await decorateSecrets(r.id, r.draft))!,
    publishedDefinition: await decorateSecrets(r.id, r.published),
    webhookHint: r.webhook_token_hint ?? null,
    versions: versions.map((v) => ({ version: v.version, publishedAt: v.published_at, publishedBy: v.published_by, publishedByName: v.display_name ?? null })),
    nextRunAt: r.next_run_at,
  };
}

/** A workflow in this workspace the caller may view (404 otherwise — ids aren't probeable). */
export async function loadWorkflow(t: Tenant, id: string, need: 'view' | 'edit' = 'view') {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw notFound('Workflow not found');
  const r = await one(`${WF_SELECT} WHERE w.id=$1 AND w.workspace_id=$2`, [id, t.workspace.id]);
  if (!r || !(need === 'edit' ? canEdit(t, r) : canView(t, r))) throw notFound('Workflow not found');
  return r;
}
