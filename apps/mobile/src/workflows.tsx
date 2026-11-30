import React, { useCallback, useState } from 'react';
import { router } from 'expo-router';
import type { WorkflowShortcut, WorkflowStartResult } from '@huddle/shared';
import { api, errorMessage } from './api';
import { ActionSheet } from './ui/Sheet';
import { IconButton, PillButton } from './ui/primitives';
import { useToast } from './ui/Toast';

/** workflows (mobile): open a workflow form screen, run shortcuts, and the ⚡ button in a channel header. */

export function openWorkflowForm(runId: string, stepId: string, replace = false) {
  const href = { pathname: '/workflow-form', params: { runId, stepId } } as const;
  if (replace) router.replace(href);
  else router.push(href);
}

/** After starting a workflow: show its form, or say how it went. */
export function useHandleStart() {
  const toast = useToast();
  return useCallback(
    (name: string, r: WorkflowStartResult) => {
      if (r.form) openWorkflowForm(r.form.runId, r.form.stepId);
      else if (r.run.status === 'failed') toast(`${name} didn’t finish: ${r.run.error ?? 'something went wrong'}`, 'alert-circle');
      else toast(r.run.status === 'waiting' ? `${name} started — waiting on someone` : `${name} ran`, 'check');
    },
    [toast],
  );
}

/** ⚡ in a channel header: the shortcuts added to this channel. */
export function WorkflowShortcutsAction({ workspaceId, channelId, variant }: { workspaceId: string; channelId: string; variant?: 'pill' }) {
  const toast = useToast();
  const handle = useHandleStart();
  const [items, setItems] = useState<WorkflowShortcut[] | null>(null);
  const [open, setOpen] = useState(false);
  const show = async () => {
    setOpen(true);
    try {
      setItems((await api.workflowShortcuts(workspaceId, channelId)).shortcuts);
    } catch (e) {
      setItems([]);
      toast(errorMessage(e), 'alert-circle');
    }
  };
  const run = async (s: WorkflowShortcut) => {
    setOpen(false);
    try {
      handle(s.name, await api.runWorkflow(workspaceId, s.id, channelId));
    } catch (e) {
      toast(errorMessage(e), 'alert-circle');
    }
  };
  return (
    <>
      {variant === 'pill' ? <PillButton icon="play-circle" label="Workflows" onPress={show} /> : <IconButton icon="zap" tone="frame" accessibilityLabel="Workflows" onPress={show} />}
      <ActionSheet
        visible={open}
        onClose={() => setOpen(false)}
        title="Workflows in this channel"
        actions={[
          ...(items === null
            ? [{ label: 'Loading…', onPress: () => {} }]
            : items.length === 0
              ? [{ label: 'No shortcuts here yet', onPress: () => setOpen(false) }]
              : items.map((s) => ({ label: `${s.iconEmoji ?? '⚡'}  ${s.label}`, onPress: () => run(s) }))),
          { label: 'All workflows', icon: 'list' as const, onPress: () => (setOpen(false), router.push('/workflows')) },
        ]}
      />
    </>
  );
}
