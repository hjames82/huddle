import type { Huddle } from '@huddle/shared';
import type { Tenant } from '../tenant';
import { hiddenFor } from './scope';

/** clients: huddles as the caller may see them (participants they may not see are left out). */
export async function scopeHuddles(t: Pick<Tenant, 'workspace' | 'userId' | 'role'>, huddles: Huddle[]): Promise<Huddle[]> {
  if (t.role !== 'guest' || !huddles.length) return huddles;
  const hidden = await hiddenFor(t.workspace.id, t.userId);
  if (!hidden.size) return huddles;
  return huddles.map((h) => ({
    ...h,
    startedBy: h.startedBy && hidden.has(h.startedBy) ? null : h.startedBy,
    participants: h.participants.filter((p) => !hidden.has(p.userId)),
    everJoinedIds: h.everJoinedIds.filter((u) => !hidden.has(u)),
  }));
}
