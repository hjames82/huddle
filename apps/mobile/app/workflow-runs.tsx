import React, { useState } from 'react';
import { FlatList, RefreshControl, View } from 'react-native';
import { Stack, useLocalSearchParams } from 'expo-router';
import { STEP_INFO, TRIGGER_INFO, type WorkflowRunDetail, type WorkflowRunInfo } from '@huddle/shared';
import { api, errorMessage } from '../src/api';
import { useStore } from '../src/store';
import { useTheme } from '../src/theme';
import { relative } from '../src/time';
import { Empty, ErrorText, ListRow, Loading, Notice, Sheet, Tag, Text } from '../src/components/ui';
import { ManageOnWeb, useLoad } from '../src/polish/bits';
import { RequireWorkspace } from '../src/components/RequireWorkspace';

const STATUS: Record<string, { label: string; tone: 'accent' | 'muted' | 'danger' }> = {
  succeeded: { label: 'Succeeded', tone: 'accent' },
  failed: { label: 'Failed', tone: 'danger' },
  waiting: { label: 'Waiting', tone: 'muted' },
  running: { label: 'Running', tone: 'muted' },
  queued: { label: 'Queued', tone: 'muted' },
  cancelled: { label: 'Cancelled', tone: 'muted' },
  skipped: { label: 'Skipped', tone: 'muted' },
};
const duration = (ms: number | null) => (ms === null ? '' : ms < 1000 ? `${ms} ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 60_000)} min`);

/** polish: a workflow's run history (read-only): status, trigger, who started it, and each step. */
function WorkflowRunsScreenInner() {
  const t = useTheme();
  const { id, name } = useLocalSearchParams<{ id: string; name?: string }>();
  const { state } = useStore();
  const wid = state.workspace!.id;
  const { data, error, setData, reload } = useLoad(() => api.workflowRuns(wid, String(id)).then((r) => r.runs), [wid, id]);
  const [more, setMore] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [open, setOpen] = useState<WorkflowRunDetail | null>(null);
  const [openErr, setOpenErr] = useState<string | null>(null);

  async function older() {
    const last = data?.at(-1);
    if (!last || !more) return;
    try {
      const r = await api.workflowRuns(wid, String(id), last.createdAt);
      if (r.runs.length === 0) setMore(false);
      setData((l) => [...(l ?? []), ...r.runs.filter((x) => !(l ?? []).some((y) => y.id === x.id))]);
    } catch {
      setMore(false);
    }
  }
  async function show(r: WorkflowRunInfo) {
    setOpenErr(null);
    try {
      setOpen((await api.workflowRun(wid, r.id)).run);
    } catch (e) {
      setOpenErr(errorMessage(e));
    }
  }

  if (!data && !error) return <Loading />;
  return (
    <>
      <Stack.Screen options={{ title: name ? String(name) : 'Workflow runs' }} />
      <FlatList
        style={{ flex: 1, backgroundColor: t.bg }}
        data={data ?? []}
        keyExtractor={(r) => r.id}
        onEndReached={older}
        onEndReachedThreshold={0.4}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => (setRefreshing(true), setMore(true), reload().finally(() => setRefreshing(false)))} />}
        ListHeaderComponent={
          <View style={{ paddingVertical: 8 }}>
            <Notice icon="activity">Every run of this workflow, newest first. Retry, cancel or edit it in Workflows on the web.</Notice>
            {error || openErr ? (
              <View style={{ paddingHorizontal: 16 }}>
                <ErrorText>{error ?? openErr}</ErrorText>
              </View>
            ) : null}
          </View>
        }
        ListEmptyComponent={<Empty icon="activity" title="No runs yet" body="Runs show up here once the workflow is triggered." />}
        ListFooterComponent={<ManageOnWeb path={`/w/${wid}/workflows/${id}/runs`} title="Open in Workflows on the web" />}
        renderItem={({ item: r }) => {
          const st = STATUS[r.status] ?? STATUS.queued;
          return (
            <ListRow
              icon={r.status === 'failed' ? 'alert-triangle' : r.status === 'succeeded' ? 'check-circle' : 'clock'}
              iconColor={r.status === 'failed' ? t.danger : undefined}
              title={`${relative(r.createdAt)}${r.test ? ' · Test run' : ''}`}
              subtitle={[TRIGGER_INFO[r.triggerType]?.label, r.triggeredByName ? `by ${r.triggeredByName}` : null, duration(r.durationMs), r.error].filter(Boolean).join(' · ')}
              numberOfLines={3}
              right={<Tag label={st.label} tone={st.tone} />}
              onPress={() => void show(r)}
              accessibilityLabel={`Run ${relative(r.createdAt)}, ${st.label}. Show steps`}
            />
          );
        }}
      />
      <Sheet visible={!!open} onClose={() => setOpen(null)} title={open ? `Run · ${(STATUS[open.status] ?? STATUS.queued).label}` : undefined}>
        {open ? (
          <View style={{ paddingBottom: 8 }}>
            <Text style={{ color: t.muted, fontSize: 13, paddingHorizontal: 20, paddingBottom: 8 }}>
              {new Date(open.createdAt).toLocaleString()} · version {open.version}
              {open.waitingFor ? ` · waiting for ${open.waitingFor.kind}` : ''}
            </Text>
            {open.steps.length === 0 ? <Text style={{ color: t.muted, paddingHorizontal: 20 }}>No steps ran.</Text> : null}
            {open.steps.map((s, i) => {
              const st = STATUS[s.status] ?? STATUS.queued;
              return (
                <ListRow
                  key={`${s.stepId}:${i}`}
                  left={<Text style={{ fontSize: 20 }}>{STEP_INFO[s.type]?.emoji ?? '•'}</Text>}
                  title={STEP_INFO[s.type]?.label ?? s.type}
                  subtitle={[s.attempts > 1 ? `${s.attempts} attempts` : null, duration(s.durationMs), s.error].filter(Boolean).join(' · ') || null}
                  numberOfLines={4}
                  right={<Tag label={st.label} tone={st.tone} />}
                />
              );
            })}
          </View>
        ) : null}
      </Sheet>
    </>
  );
}

/** Waits for the workspace (cold start from a link). */
export default function WorkflowRunsScreen() {
  return (
    <RequireWorkspace>
      <WorkflowRunsScreenInner />
    </RequireWorkspace>
  );
}
