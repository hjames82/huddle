import { useCallback, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { WorkflowShortcut } from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { useWorkspace } from '../../state/workspace';
import { Menu, type MenuEntry } from '../ui/Menu';
import { Icon } from '../ui/Icon';
import { useToast } from '../ui/Toast';
import { openWorkflowForm } from './WorkflowForm';

/**
 * "⚡ Workflows": the shortcuts added to a channel, from the channel header and the composer.
 * Choosing one starts it; if its first step is a form for you, the form opens right away.
 */
export function useRunShortcut(channelId: string) {
  const { wid } = useWorkspace();
  const toast = useToast();
  return useCallback(
    async (s: WorkflowShortcut) => {
      try {
        const r = await api.runWorkflow(wid, s.id, channelId);
        if (r.form) openWorkflowForm(r.form);
        else if (r.run.status === 'failed') toast(`${s.name} didn’t finish: ${r.run.error ?? 'something went wrong'}`, 'error');
        else toast(r.run.status === 'waiting' ? `${s.name} started — waiting on someone` : `${s.name} ran`, 'success');
      } catch (e) {
        toast(errMsg(e), 'error');
      }
    },
    [wid, channelId, toast],
  );
}

export function WorkflowShortcutsButton({ channelId, variant = 'header' }: { channelId: string; variant?: 'header' | 'composer' }) {
  const { wid, me, channels } = useWorkspace();
  const nav = useNavigate();
  const kind = channels.find((c) => c.id === channelId)?.kind;
  const [items, setItems] = useState<WorkflowShortcut[] | null>(null);
  const runShortcut = useRunShortcut(channelId);
  const load = useCallback(() => {
    api
      .workflowShortcuts(wid, channelId)
      .then((r) => setItems(r.shortcuts))
      .catch(() => setItems([]));
  }, [wid, channelId]);

  const entries = (): MenuEntry[] => [
    { heading: 'Workflows in this channel' },
    ...(items === null
      ? [{ label: 'Loading…', disabled: true }]
      : items.length === 0
        ? [{ label: <span className="muted">No shortcuts here yet</span>, disabled: true, ariaLabel: 'No shortcuts here yet' }]
        : items.map((s) => ({ label: s.label, icon: <span className="wf-menu-emoji">{s.iconEmoji ?? '⚡'}</span>, hint: s.label !== s.name ? s.name : undefined, onSelect: () => runShortcut(s) }))),
    'sep',
    ...(me.role !== 'guest' ? [{ label: 'Browse & build workflows', icon: 'flow' as const, onSelect: () => nav(`/w/${wid}/workflows`) }] : []),
  ];

  if (kind === 'dm' || kind === 'group_dm') return null;
  return (
    <Menu
      label="Workflows"
      className={variant === 'composer' ? 'cb-btn' : 'icon-btn'}
      items={entries}
      align={variant === 'composer' ? 'start' : 'end'}
      placement={variant === 'composer' ? 'up' : undefined}
      width={280}
      onOpenChange={(open) => open && load()}
    >
      <Icon name="zap" size={16} />
    </Menu>
  );
}
