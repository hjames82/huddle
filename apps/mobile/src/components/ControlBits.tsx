import React, { useCallback, useState } from 'react';
import { Alert, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import {
  channelRetentionLabel,
  daysFromNow,
  GUEST_EXPIRY_PRESETS,
  RETENTION_PRESETS,
  retentionLabel,
  type ChannelRetention,
  type HealthFinding,
  type HealthReport,
} from '@huddle/shared';
import { api, errorMessage } from '../api';
import { useTheme } from '../theme';
import { ActionSheet, Button, Icon, ListRow, SectionHeader, Segmented, Text } from './ui';

/** Guest access period: never, or 7/30/90 days from now. */
export function GuestExpiryChooser({ value, onChange }: { value: number | null; onChange: (days: number | null) => void }) {
  return (
    <Segmented<number | null>
      value={value}
      onChange={onChange}
      options={[{ label: 'No expiry', value: null }, ...GUEST_EXPIRY_PRESETS.map((d) => ({ label: `${d} days`, value: d as number }))]}
    />
  );
}

export const guestExpiryIso = (days: number | null) => (days ? daysFromNow(days) : null);

/** Row + sheet for a channel's retention override (admins). */
export function RetentionRow({ value, workspaceDays, onChange }: { value: ChannelRetention | undefined; workspaceDays: number | null; onChange: (v: ChannelRetention) => void }) {
  const [open, setOpen] = useState(false);
  const v = value ?? null;
  const opts: { label: string; value: ChannelRetention }[] = [
    { label: channelRetentionLabel(null, workspaceDays), value: null },
    { label: 'Keep forever', value: 'forever' },
    ...RETENTION_PRESETS.map((d) => ({ label: retentionLabel(d), value: d as ChannelRetention })),
  ];
  return (
    <>
      <ListRow icon="clock" title="Keep messages" subtitle={channelRetentionLabel(v, workspaceDays)} chevron onPress={() => setOpen(true)} />
      <ActionSheet
        visible={open}
        onClose={() => setOpen(false)}
        title="Keep messages in this channel"
        actions={opts.map((o) => ({ label: o.label, checked: o.value === v, onPress: () => onChange(o.value) }))}
      />
    </>
  );
}

/** Admin home: the workspace health check with one-tap fixes. */
export function HealthSection({ workspaceId }: { workspaceId: string }) {
  const t = useTheme();
  const [report, setReport] = useState<HealthReport | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(() => {
    api.healthCheck(workspaceId).then((r) => setReport(r.report), () => {});
  }, [workspaceId]);
  useFocusEffect(load);

  function fix(f: HealthFinding) {
    if (!f.fix) return;
    const action = f.fix.action;
    Alert.alert(`${f.fix.label}?`, f.fix.confirm, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: f.fix.label,
        style: action === 'set_guest_expiry' ? 'default' : 'destructive',
        onPress: async () => {
          setBusy(f.id);
          try {
            const r = await api.fixHealth(workspaceId, action);
            setReport(r.report);
          } catch (e) {
            Alert.alert('Could not fix that', errorMessage(e));
          } finally {
            setBusy(null);
          }
        },
      },
    ]);
  }

  const link = (tab: string) => {
    if (tab === 'members') router.push('/admin/members');
    else if (tab === 'security' || tab === 'policies') router.push('/admin/policies');
    else if (tab === 'data') router.push('/admin/data');
    else if (tab === 'requests') router.push('/admin/requests');
  };

  return (
    <>
      <SectionHeader>Health</SectionHeader>
      {!report ? (
        <Text style={{ color: t.muted, paddingHorizontal: 16 }}>Checking…</Text>
      ) : report.findings.length === 0 ? (
        <View style={{ flexDirection: 'row', gap: 8, paddingHorizontal: 16, alignItems: 'center' }}>
          <Icon name="check-circle" size={18} color={t.accentInk} />
          <Text style={{ fontSize: 15 }}>Everything looks good.</Text>
        </View>
      ) : (
        <>
          <Text style={{ color: t.muted, fontSize: 13, paddingHorizontal: 16, marginBottom: 4 }}>{`${report.passed} of ${report.total} checks look good`}</Text>
          {report.findings.map((f) => (
            <View key={f.id} style={{ flexDirection: 'row', gap: 12, paddingHorizontal: 16, paddingVertical: 10, borderTopWidth: 1, borderTopColor: t.border }}>
              <View style={{ width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: f.severity === 'warning' ? t.warningBg : t.chip }}>
                <Icon name={f.severity === 'warning' ? 'alert-triangle' : 'info'} size={15} color={t.text} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 15, fontWeight: '700' }}>{f.title}</Text>
                <Text style={{ color: t.muted, fontSize: 13, lineHeight: 18, marginTop: 2 }}>{f.detail}</Text>
                {f.items.length > 0 && f.id !== 'single_owner' ? (
                  <Text style={{ color: t.muted, fontSize: 13, marginTop: 4 }} numberOfLines={2}>
                    {f.items.slice(0, 5).map((i) => i.label).join(', ') + (f.count > 5 ? ` and ${f.count - 5} more` : '')}
                  </Text>
                ) : null}
                {f.fix || (f.link && f.link.tab !== 'channels') ? (
                  <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
                    {f.fix ? <Button size="sm" kind="secondary" title={f.fix.label} loading={busy === f.id} onPress={() => fix(f)} /> : null}
                    {f.link && f.link.tab !== 'channels' ? <Button size="sm" kind="ghost" title={f.link.label} onPress={() => link(f.link!.tab)} /> : null}
                  </View>
                ) : null}
              </View>
            </View>
          ))}
        </>
      )}
    </>
  );
}

/** Pending requests waiting for an admin; refreshed when the screen is focused. */
export function usePendingRequests(workspaceId: string) {
  const [n, setN] = useState(0);
  const load = useCallback(() => {
    api.pendingRequestCount(workspaceId).then((r) => setN(r.pending), () => {});
  }, [workspaceId]);
  useFocusEffect(load);
  return n;
}
