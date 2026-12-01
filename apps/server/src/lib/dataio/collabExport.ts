import { canvasToMarkdown, DELETED_USER_ID, DELETED_USER_NAME, listToCsv, type ListColumn, type Role } from '@huddle/shared';
import { q } from '../../db';
import { currentDoc } from '../collab/ydoc';
import { visiblePeople } from '../harden/people';
import type { ZipWriter } from './zip';

/**
 * collab × dataio: canvases (Markdown + JSON) and lists (CSV + JSON) in export archives.
 *
 * Workspace export (owners): standalone canvases and every list, plus the canvases of the channels
 * being exported (DM canvases only when DMs are included). Personal export: the canvases and lists
 * the person created. Broken's Slack importer doesn't read these folders back (Slack has no such
 * objects); they're for keeping and for other tools.
 */
const safe = (s: string) => s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '_').slice(0, 80) || 'untitled';

export async function addCollabToZip(
  zip: ZipWriter,
  workspaceId: string,
  scope: { channelIds: string[] } | { createdBy: string; role: Role },
): Promise<{ canvases: number; lists: number }> {
  const personal = 'createdBy' in scope;
  const canvases = personal
    ? await q(`SELECT * FROM canvases WHERE workspace_id=$1 AND created_by=$2 ORDER BY created_at`, [workspaceId, scope.createdBy])
    : await q(`SELECT * FROM canvases WHERE workspace_id=$1 AND (channel_id IS NULL OR channel_id = ANY($2::uuid[])) ORDER BY created_at`, [workspaceId, scope.channelIds]);
  const lists = personal
    ? await q(`SELECT * FROM lists WHERE workspace_id=$1 AND created_by=$2 ORDER BY created_at`, [workspaceId, scope.createdBy])
    : await q(`SELECT * FROM lists WHERE workspace_id=$1 ORDER BY created_at`, [workspaceId]);
  if (!canvases.length && !lists.length) return { canvases: 0, lists: 0 };

  // Person cells: names as the exporter may see them (owners: everyone; a guest's own export: shared people).
  const people = await q<{ user_id: string; display_name: string }>(
    `SELECT wm.user_id, u.display_name FROM workspace_members wm JOIN users u ON u.id = wm.user_id WHERE wm.workspace_id=$1`,
    [workspaceId],
  );
  const names = new Map(people.map((p) => [p.user_id, p.display_name]));
  const vis = personal ? await visiblePeople({ workspace: { id: workspaceId } as any, userId: scope.createdBy, role: scope.role }) : null;
  const nameOf = (id: string) => (id === DELETED_USER_ID ? DELETED_USER_NAME : vis && !vis.has(id) ? 'Someone' : names.get(id) ?? DELETED_USER_NAME);

  for (const c of canvases) {
    const doc = await currentDoc(c.id);
    const base = zip.uniqueName(`canvases/${safe(c.title)}-${c.id.slice(0, 8)}`);
    await zip.addBuffer(`${base}.md`, canvasToMarkdown(doc, c.title));
    await zip.addBuffer(
      `${base}.json`,
      JSON.stringify({ id: c.id, title: c.title, channelId: c.channel_id, createdBy: c.created_by ?? DELETED_USER_ID, createdAt: c.created_at, updatedAt: c.updated_at, doc }, null, 2),
    );
  }
  for (const l of lists) {
    const items = await q(`SELECT id, "values", position, created_by, created_at, updated_at FROM list_items WHERE list_id=$1 ORDER BY position, created_at`, [l.id]);
    const base = zip.uniqueName(`lists/${safe(l.title)}-${l.id.slice(0, 8)}`);
    await zip.addBuffer(`${base}.csv`, '﻿' + listToCsv(l.columns as ListColumn[], items.map((i) => ({ values: i.values })), nameOf));
    await zip.addBuffer(
      `${base}.json`,
      JSON.stringify(
        {
          id: l.id,
          title: l.title,
          description: l.description,
          columns: l.columns,
          createdBy: l.created_by ?? DELETED_USER_ID,
          createdAt: l.created_at,
          items: items.map((i) => ({ id: i.id, values: i.values, position: Number(i.position), createdBy: i.created_by ?? DELETED_USER_ID, createdAt: i.created_at, updatedAt: i.updated_at })),
        },
        null,
        2,
      ),
    );
  }
  return { canvases: canvases.length, lists: lists.length };
}
