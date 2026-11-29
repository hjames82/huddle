import React, { useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { Text } from '../../src/ui/Text';
import { router } from 'expo-router';
import type { WorkspaceStats } from '@huddle/shared';
import { api } from '../../src/api';
import { useStore } from '../../src/store';
import { useTheme } from '../../src/theme';
import { AdminOnly } from '../../src/components/AdminOnly';
import { Row, SectionTitle } from '../../src/components/ui';

function Stat({ label, value }: { label: string; value: number | string }) {
  const t = useTheme();
  return (
    <View style={{ flex: 1, minWidth: '45%', backgroundColor: t.surface, borderRadius: 12, padding: 14 }}>
      <Text style={{ color: t.text, fontSize: 24, fontWeight: '700' }}>{value}</Text>
      <Text style={{ color: t.muted, fontSize: 12, marginTop: 2 }}>{label}</Text>
    </View>
  );
}

function AdminHome() {
  const t = useTheme();
  const { state } = useStore();
  const ws = state.workspace!;
  const [stats, setStats] = useState<WorkspaceStats | null>(null);

  useEffect(() => {
    api.stats(ws.id).then((r) => setStats(r.stats)).catch(() => {});
  }, [ws.id]);

  const max = Math.max(1, ...(stats?.messagesByDay.map((d) => d.count) ?? [1]));
  const chevron = <Text style={{ color: t.muted }}>›</Text>;
  return (
    <ScrollView style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={{ paddingBottom: 40 }}>
      <SectionTitle>{ws.name} at a glance</SectionTitle>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, paddingHorizontal: 16 }}>
        <Stat label="Members" value={stats?.members ?? '—'} />
        <Stat label="Active this week" value={stats?.activeMembers7d ?? '—'} />
        <Stat label="Channels" value={stats?.channels ?? '—'} />
        <Stat label="Messages this week" value={stats?.messages7d ?? '—'} />
      </View>
      {stats ? (
        <View style={{ paddingHorizontal: 16, marginTop: 14 }}>
          <Text style={{ color: t.muted, fontSize: 12, marginBottom: 6 }}>Messages per day, last 14 days</Text>
          <View style={{ flexDirection: 'row', alignItems: 'flex-end', height: 60, gap: 3 }} accessibilityLabel="Messages per day chart">
            {stats.messagesByDay.map((d) => (
              <View key={d.day} style={{ flex: 1, height: Math.max(2, (d.count / max) * 60), backgroundColor: t.accent, borderRadius: 2 }} />
            ))}
          </View>
        </View>
      ) : null}
      <SectionTitle>Manage</SectionTitle>
      <Row title="Members & invites" subtitle="Roles, deactivation, invite links" onPress={() => router.push('/admin/members')} right={chevron} />
      <Row title="User groups" subtitle="Groups like @design that people can mention" onPress={() => router.push('/directory?tab=groups')} right={chevron} />
      <Row title="Policies" subtitle="Who can do what, retention, features" onPress={() => router.push('/admin/policies')} right={chevron} />
      <Row title="Audit log" subtitle="Every admin-relevant change" onPress={() => router.push('/admin/audit')} right={chevron} />
    </ScrollView>
  );
}

export default function Screen() {
  return (
    <AdminOnly>
      <AdminHome />
    </AdminOnly>
  );
}
