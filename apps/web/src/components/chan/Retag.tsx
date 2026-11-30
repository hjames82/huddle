import { INTENT_INFO, INTENT_KINDS, type IntentKind, type Message } from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { useWorkspace } from '../../state/workspace';
import type { MenuEntry } from '../ui/Menu';
import { useToast } from '../ui/Toast';

/**
 * chan: re-tag a message after posting (FYI / Needs reply / Action needed / no tag). Only the
 * sender; returns null for anyone else. Keeps existing assignees when switching between
 * Needs reply and Action needed (the server re-checks them).
 */
export function useRetagItems(m: Message, onChange: (m: Message) => void): MenuEntry[] | null {
  const { wid, me } = useWorkspace();
  const toast = useToast();
  if (m.userId !== me.userId || m.deleted || m.app) return null;
  const current = m.intent?.kind ?? null;
  async function set(kind: IntentKind | null) {
    try {
      const keep = kind && kind !== 'fyi' && m.intent && m.intent.kind !== 'fyi' ? m.intent.targets.map((t) => t.userId) : undefined;
      const r = await api.setIntent(wid, m.id, { intent: kind, ...(keep?.length ? { assigneeIds: keep } : {}), ...(kind && m.intent?.dueAt ? { dueAt: m.intent.dueAt } : {}) });
      onChange(r.message);
      toast(kind ? `Tagged ${INTENT_INFO[kind].label}` : 'Tag removed', 'success');
    } catch (e) {
      toast(errMsg(e), 'error');
    }
  }
  return [
    ...INTENT_KINDS.map((k) => ({ label: INTENT_INFO[k].label, checked: current === k, onSelect: () => void set(k) })),
    ...(current ? (['sep', { label: 'Remove tag', icon: 'close' as const, onSelect: () => void set(null) }] as MenuEntry[]) : []),
  ];
}
