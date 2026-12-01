import React, { useCallback, useEffect, useState } from 'react';
import { RefreshControl, ScrollView, View } from 'react-native';
import { router } from 'expo-router';
import type { WorkflowFormRequest, WorkflowSummary } from '@huddle/shared';
import { api, errorMessage } from '../src/api';
import { useStore } from '../src/store';
import { useTheme } from '../src/theme';
import { ActionSheet, Empty, ErrorText, ListRow, Notice, SectionHeader, Tag, useToast } from '../src/components/ui';
import { Text } from '../src/ui/Text';
import { openWorkflowForm, useHandleStart } from '../src/workflows';
import { readable } from '../src/layout/adaptive';

const STATUS: Record<string, string> = { succeeded: 'Last run OK', failed: 'Last run failed', waiting: 'Waiting', running: 'Running', queued: 'Queued', cancelled: 'Cancelled' };

/** Workflows on mobile: forms waiting for you, shortcuts you can run, and the workflows you own (build on the web). */
export default function WorkflowsScreen() {
  const t = useTheme();
  const toast = useToast();
  const handle = useHandleStart();
  const { state } = useStore();
  const wid = state.workspace?.id;
  const [forms, setForms] = useState<WorkflowFormRequest[]>([]);
  const [shortcuts, setShortcuts] = useState<WorkflowSummary[] | null>(null);
  const [mine, setMine] = useState<WorkflowSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [picking, setPicking] = useState<WorkflowSummary | null>(null);

  const load = useCallback(async () => {
    if (!wid) return;
    try {
      const [f, s, m] = await Promise.all([api.pendingWorkflowForms(wid), api.listWorkflows(wid, 'workspace'), state.me?.role === 'guest' ? null : api.listWorkflows(wid, 'all')]);
      setForms(f.forms);
      setShortcuts(s.workflows.filter((w) => w.triggerType === 'shortcut'));
      setMine(m?.workflows ?? []);
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [wid, state.me?.role]);
  useEffect(() => {
    load();
  }, [load]);

  const myChannels = (w: WorkflowSummary) => state.channels.filter((c) => w.channelIds.includes(c.id) && c.isMember);
  const run = async (w: WorkflowSummary, channelId: string) => {
    setPicking(null);
    try {
      handle(w.name, await api.runWorkflow(wid!, w.id, channelId));
      load();
    } catch (e) {
      toast(errorMessage(e), 'alert-circle');
    }
  };
  const start = (w: WorkflowSummary) => {
    const chans = myChannels(w);
    if (chans.length === 1) run(w, chans[0].id);
    else if (chans.length === 0) toast('Join a channel this workflow is added to first', 'info');
    else setPicking(w);
  };

  return (
    <ScrollView contentContainerStyle={readable()} style={{ flex: 1, backgroundColor: t.bg }} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => (setRefreshing(true), load().finally(() => setRefreshing(false)))} />}>
      <View style={{ padding: 16, gap: 8 }}>
        <Notice icon="monitor">Run shortcuts and fill in forms here. Build and edit workflows in Workflows on the web.</Notice>
        {error ? <ErrorText>{error}</ErrorText> : null}
      </View>
      {forms.length > 0 ? (
        <>
          <SectionHeader>Waiting for you</SectionHeader>
          {forms.map((f) => (
            <ListRow
              key={`${f.runId}:${f.stepId}`}
              left={<Text style={{ fontSize: 22 }}>{f.workflowEmoji ?? '⚡'}</Text>}
              title={f.title}
              subtitle={f.workflowName}
              onPress={() => openWorkflowForm(f.runId, f.stepId)}
              chevron
              bold
            />
          ))}
        </>
      ) : null}
      <SectionHeader>Shortcuts</SectionHeader>
      {shortcuts && shortcuts.length === 0 ? <Empty icon="zap" title="No shortcuts yet" body="Published shortcuts appear here and under ⚡ in the channels they’re added to." /> : null}
      {(shortcuts ?? []).map((w) => (
        <ListRow
          key={w.id}
          left={<Text style={{ fontSize: 22 }}>{w.iconEmoji ?? '⚡'}</Text>}
          title={w.name}
          subtitle={w.description || w.triggerSummary}
          onPress={() => start(w)}
          accessibilityLabel={`Run ${w.name}`}
          right={<Tag label="Run" tone="accent" />}
        />
      ))}
      {mine.length > 0 ? (
        <>
          <SectionHeader>Yours & shared with you</SectionHeader>
          {mine.map((w) => (
            <ListRow
              key={w.id}
              left={<Text style={{ fontSize: 22 }}>{w.iconEmoji ?? '⚡'}</Text>}
              title={w.name}
              subtitle={`${w.triggerSummary}${w.lastRunStatus ? ` · ${STATUS[w.lastRunStatus]}` : ''}`}
              right={!w.published ? <Tag label="Draft" /> : !w.enabled || w.adminDisabled ? <Tag label="Off" tone="danger" /> : null}
              onPress={() => router.push({ pathname: '/workflow-runs', params: { id: w.id, name: w.name } })} // polish: run history
              accessibilityLabel={`${w.name}. Show run history`}
              chevron
            />
          ))}
        </>
      ) : null}
      <View style={{ height: 32 }} />
      <ActionSheet
        visible={!!picking}
        onClose={() => setPicking(null)}
        title={picking ? `Run ${picking.name} in…` : undefined}
        actions={picking ? myChannels(picking).map((c) => ({ label: `#${c.name}`, onPress: () => run(picking, c.id) })) : []}
      />
    </ScrollView>
  );
}

