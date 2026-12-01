import React, { useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { Text } from '../../src/ui/Text';
import { router } from 'expo-router';
import type { WorkspaceStats } from '@huddle/shared';
import { api } from '../../src/api';
import { useStore } from '../../src/store';
import { useTheme } from '../../src/theme';
import { AdminOnly } from '../../src/components/AdminOnly';
import { Badge, Row, SectionTitle } from '../../src/components/ui';
import { HealthSection, usePendingRequests } from '../../src/components/ControlBits';
import { readable } from '../../src/layout/adaptive';

function Stat({ label, value }: { label: string; value: number | string }) {
  const t = useTheme();
  return (
    <View style={{ flex: 1, minWidth: '45%', borderWidth: 1, borderColor: t.border, borderRadius: 12, padding: 14 }}>
      <Text style={{ fontSize: 26, fontWeight: '900' }}>{value}</Text>
      <Text style={{ color: t.muted, fontSize: 13, marginTop: 2 }}>{label}</Text>
    </View>
  );
}

function AdminHome() {
  const t = useTheme();
  const { state } = useStore();
  const ws = state.workspace!;
  const [stats, setStats] = useState<WorkspaceStats | null>(null);
  const pending = usePendingRequests(ws.id);

  useEffect(() => {
    api.stats(ws.id).then((r) => setStats(r.stats)).catch(() => {});
  }, [ws.id]);

  const max = Math.max(1, ...(stats?.messagesByDay.map((d) => d.count) ?? [1]));
  return (
    <ScrollView style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={[{ paddingBottom: 40 }, readable()]}>
      <SectionTitle>{ws.name} at a glance</SectionTitle>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, paddingHorizontal: 16 }}>
        <Stat label="Members" value={stats?.members ?? '—'} />
        <Stat label="Active this week" value={stats?.activeMembers7d ?? '—'} />
        <Stat label="Channels" value={stats?.channels ?? '—'} />
        <Stat label="Messages this week" value={stats?.messages7d ?? '—'} />
      </View>
      {stats ? (
        <View style={{ paddingHorizontal: 16, marginTop: 14 }}>
          <Text style={{ color: t.muted, fontSize: 13, fontWeight: '700', marginBottom: 8 }}>Messages per day, last 14 days</Text>
          <View style={{ flexDirection: 'row', alignItems: 'flex-end', height: 60, gap: 3 }} accessibilityLabel="Messages per day chart">
            {stats.messagesByDay.map((d) => (
              <View key={d.day} style={{ flex: 1, height: Math.max(2, (d.count / max) * 60), backgroundColor: t.accent, borderRadius: 3 }} />
            ))}
          </View>
        </View>
      ) : null}
      <HealthSection workspaceId={ws.id} />
      <SectionTitle>Manage</SectionTitle>
      <Row
        icon="inbox"
        chevron
        title="Requests"
        subtitle="Channels and invites waiting for approval"
        right={pending ? <Badge count={pending} /> : undefined}
        onPress={() => router.push('/admin/requests')}
      />
      <Row icon="users" chevron title="Members & invites" subtitle="Roles, guest access, invite links" onPress={() => router.push('/admin/members')} />
      <Row icon="at-sign" chevron title="User groups" subtitle="Groups like @design that people can mention" onPress={() => router.push('/directory?tab=groups')} />
      <Row icon="briefcase" chevron title="Clients" subtitle="Client companies, their people and channels" onPress={() => router.push('/admin/clients')} />
      <Row icon="layers" chevron title="Policy presets" subtitle="Simple team, Company or Client-facing" onPress={() => router.push('/admin/presets')} />
      <Row icon="sliders" chevron title="Policies" subtitle="Who can do what, retention, features" onPress={() => router.push('/admin/policies')} />
      <Row icon="hash" chevron title="Channels" subtitle="Default channels, who can post, retention, archive" onPress={() => router.push('/admin/channels')} />
      <Row icon="smile" chevron title="Custom emoji" subtitle="Add and remove your team’s emoji" onPress={() => router.push('/admin/emoji')} />
      <Row icon="user" chevron title="Profile fields" subtitle="Team, office and other fields on every profile" onPress={() => router.push('/admin/profile-fields')} />
      <Row icon="grid" chevron title="Apps" subtitle="Installed apps: approve, turn off, uninstall" onPress={() => router.push('/admin/apps')} />
      <Row icon="tool" chevron title="Connected tools" subtitle="MCP servers Ask Broken AI can use" onPress={() => router.push('/admin/mcp-tools')} />
      <Row icon="shield" chevron title="Single sign-on" subtitle="Identity provider, domains and enforcement" onPress={() => router.push('/admin/sso')} />
      <Row icon="list" chevron title="Audit log" subtitle="Every admin-relevant change" onPress={() => router.push('/admin/audit')} />
      <Row icon="database" chevron title="Your data" subtitle="Where it lives, retention, import & export" onPress={() => router.push('/admin/data')} />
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
