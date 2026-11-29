import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Linking, View } from 'react-native';
import { DATAIO_ACTIVE_STATUSES, dataioStatusLabel, formatBytes, type DataioJob, type DataioJobKind, type ExportReport, type ImportReport } from '@huddle/shared';
import { api, errorMessage } from '../api';
import { useStore } from '../store';
import { useTheme } from '../theme';
import { Text } from '../ui/Text';
import { ListRow } from '../ui/primitives';

/**
 * dataio on mobile: status only. Jobs are started on the web (imports, workspace exports) or with
 * "Download my data"; here you see how they're doing and can open a finished download.
 * Live via the `dataio.job` socket event, with a light poll as a fallback while something runs.
 */
export function useDataioJobs(wid: string, kind: DataioJobKind) {
  const { actions } = useStore();
  const [jobs, setJobs] = useState<DataioJob[] | null>(null);
  const reload = useCallback(() => api.listDataioJobs(wid, kind).then((r) => setJobs(r.jobs), () => {}), [wid, kind]);
  useEffect(() => {
    reload();
  }, [reload]);
  useEffect(() => {
    const sock = actions.getSocket();
    if (!sock) return;
    const on = (p: { workspaceId: string; job: DataioJob }) => {
      if (p.workspaceId !== wid || p.job.kind !== kind) return;
      setJobs((list) => [p.job, ...(list ?? []).filter((j) => j.id !== p.job.id)].sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
    };
    sock.on('dataio.job', on);
    return () => {
      sock.off('dataio.job', on);
    };
  }, [actions, wid, kind]);
  const active = jobs?.some((j) => DATAIO_ACTIVE_STATUSES.includes(j.status));
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  useEffect(() => {
    if (!active) return;
    timer.current = setInterval(reload, 4000);
    return () => {
      if (timer.current) clearInterval(timer.current);
    };
  }, [active, reload]);
  return { jobs, reload, setJobs };
}

export function ProgressBar({ job }: { job: DataioJob }) {
  const t = useTheme();
  const p = job.progress;
  const value = p && p.total > 1 ? Math.min(1, p.done / p.total) : null;
  return (
    <View style={{ paddingHorizontal: 16, paddingVertical: 8 }} accessibilityRole="progressbar" accessibilityValue={value === null ? undefined : { min: 0, max: 100, now: Math.round(value * 100) }}>
      <Text style={{ fontSize: 13, color: t.muted, marginBottom: 6 }}>{p?.phase ?? dataioStatusLabel(job.status)}</Text>
      <View style={{ height: 6, borderRadius: 3, backgroundColor: t.border, overflow: 'hidden' }}>
        <View style={{ height: 6, width: `${Math.round((value ?? 0.3) * 100)}%`, backgroundColor: t.accent, opacity: value === null ? 0.5 : 1 }} />
      </View>
    </View>
  );
}

export async function openDownload(wid: string, job: DataioJob) {
  const { url } = await api.dataioDownloadLink(wid, job.id);
  await Linking.openURL(url);
}

function summary(job: DataioJob) {
  if (job.status === 'done' && job.kind === 'slack_import' && job.report) {
    const r = job.report as ImportReport;
    return `${r.messages.imported.toLocaleString()} messages · ${r.channels.created} new channels · ${r.users.placeholders} people to claim`;
  }
  if (job.status === 'done' && job.report) {
    const r = job.report as ExportReport;
    return `${r.messages.toLocaleString()} messages · ${formatBytes(r.bytes)}`;
  }
  return job.error ?? (job.kind === 'slack_import' ? job.filename ?? '' : '');
}

/** One job as a list row (+ progress while running; tap to download a finished export). */
export function JobRow({ wid, job, onError }: { wid: string; job: DataioJob; onError: (m: string) => void }) {
  const expired = job.status === 'expired' || (!!job.expiresAt && Date.parse(job.expiresAt) < Date.now());
  const canDownload = job.kind !== 'slack_import' && job.status === 'done' && !expired;
  const running = DATAIO_ACTIVE_STATUSES.includes(job.status);
  return (
    <>
      <ListRow
        icon={job.kind === 'slack_import' ? 'upload' : canDownload ? 'download' : job.status === 'failed' ? 'alert-triangle' : 'archive'}
        title={`${new Date(job.createdAt).toLocaleDateString(undefined, { dateStyle: 'medium' })} · ${expired ? 'Expired' : dataioStatusLabel(job.status)}`}
        subtitle={summary(job) || null}
        chevron={canDownload}
        onPress={canDownload ? () => openDownload(wid, job).catch((e) => onError(errorMessage(e))) : undefined}
        accessibilityLabel={canDownload ? 'Download archive' : undefined}
      />
      {running ? <ProgressBar job={job} /> : null}
    </>
  );
}

/** Admin → Your data: the latest Slack imports and workspace exports, live. */
export function DataioAdminStatus({ wid }: { wid: string }) {
  const t = useTheme();
  const imports = useDataioJobs(wid, 'slack_import').jobs ?? [];
  const exports = useDataioJobs(wid, 'workspace_export').jobs ?? [];
  const [err, setErr] = useState<string | null>(null);
  const list = [...imports.slice(0, 3), ...exports.slice(0, 3)].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return (
    <>
      {list.length === 0 ? <Text style={{ color: t.muted, paddingHorizontal: 16, paddingVertical: 8 }}>No imports or exports yet.</Text> : null}
      {list.map((j) => (
        <View key={j.id}>
          <Text style={{ fontSize: 12, color: t.muted, paddingHorizontal: 16, paddingTop: 8 }}>{j.kind === 'slack_import' ? 'Slack import' : 'Workspace export'}</Text>
          <JobRow wid={wid} job={j} onError={setErr} />
        </View>
      ))}
      {err ? <Text style={{ color: t.danger, paddingHorizontal: 16 }}>{err}</Text> : null}
    </>
  );
}

/** Channel info → Integrations: which feeds post here and whether the channel takes email (manage them on the web). */
export function ChannelIntegrationsStatus({ wid, channelId }: { wid: string; channelId: string }) {
  const t = useTheme();
  const [data, setData] = useState<import('@huddle/shared').ChannelIntegrations | null>(null);
  useEffect(() => {
    api.channelIntegrations(wid, channelId).then((r) => setData(r.integrations), () => {});
  }, [wid, channelId]);
  if (!data || (!data.feeds.length && !data.email)) return null;
  return (
    <>
      <Text style={{ fontSize: 13, fontWeight: '700', color: t.muted, paddingHorizontal: 16, paddingTop: 20, paddingBottom: 6 }}>INTEGRATIONS</Text>
      {data.feeds.map((f) => (
        <ListRow key={f.id} icon="rss" title={f.title} subtitle={f.paused ? 'Paused after repeated errors' : f.lastError ?? f.url} />
      ))}
      {data.email ? (
        <ListRow icon="mail" title={data.email.address ?? 'Has an email address'} subtitle={data.email.enabled ? 'Emails sent here are posted in this channel' : 'Email is switched off'} />
      ) : null}
      <Text style={{ color: t.muted, fontSize: 12, paddingHorizontal: 16, paddingTop: 4 }}>Add feeds with /feed subscribe, or manage integrations on the web.</Text>
    </>
  );
}
