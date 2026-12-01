import React, { useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { channelRetentionLabel, formatBytes, retentionLabel, type DataSummary } from '@huddle/shared';
import { api } from '../../src/api';
import { useStore } from '../../src/store';
import { useTheme } from '../../src/theme';
import { AdminOnly } from '../../src/components/AdminOnly';
import { DataioAdminStatus } from '../../src/components/DataioBits';
import { ExportStarter } from '../../src/polish/ExportStarter';
import { ManageOnWeb } from '../../src/polish/bits';
import { Icon, ListRow, Notice, SectionTitle, Text } from '../../src/components/ui';
import { readable } from '../../src/layout/adaptive';

function Data() {
  const t = useTheme();
  const { state } = useStore();
  const ws = state.workspace!;
  const [s, setS] = useState<DataSummary | null>(null);
  useEffect(() => {
    api.dataSummary(ws.id).then((r) => setS(r.summary), () => {});
  }, [ws.id]);
  const days = s?.retention.workspaceDays ?? ws.settings.messageRetentionDays;
  return (
    <ScrollView style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={[{ paddingBottom: 40 }, readable()]}>
      <View style={{ margin: 16, padding: 14, borderRadius: 12, backgroundColor: t.accentSoft, flexDirection: 'row', gap: 12 }}>
        <Icon name="shield" size={22} color={t.accentInk} />
        <View style={{ flex: 1 }}>
          <Text style={{ fontSize: 16, fontWeight: '900' }}>Your data stays on your server</Text>
          <Text style={{ fontSize: 14, lineHeight: 20, marginTop: 4 }}>
            {`${ws.name} runs on a self-hosted Huddle server. Messages, files and member details live only in your own database and disk.`}
          </Text>
        </View>
      </View>
      <SectionTitle>Where it lives</SectionTitle>
      {s ? (
        <>
          <ListRow icon="database" title="Messages & members" subtitle={`${s.database.engine} · ${s.database.name} on ${s.database.host}`} />
          <ListRow icon="hard-drive" title="Files" subtitle={`${s.files.storage} · ${s.files.location}`} />
          <ListRow
            icon="bar-chart-2"
            title="Size"
            subtitle={`${s.counts.messages.toLocaleString()} messages · ${s.files.count} files (${formatBytes(s.files.bytes)}) · ${s.counts.channels} channels · ${s.counts.members} members`}
          />
        </>
      ) : (
        <Text style={{ color: t.muted, paddingHorizontal: 16 }}>Loading…</Text>
      )}
      <SectionTitle>How long it’s kept</SectionTitle>
      <ListRow icon="clock" title={days === null ? 'Kept forever' : `Kept for ${retentionLabel(days).toLowerCase()}`} subtitle="Unless a channel has its own setting. Change it in Policies." />
      {(s?.retention.overrides ?? []).map((o) => (
        <ListRow key={o.channelId} icon={o.kind === 'private' ? 'lock' : 'hash'} title={o.name} subtitle={channelRetentionLabel(o.retentionDays, days)} />
      ))}
      <SectionTitle>Import & export</SectionTitle>
      {ws.role === 'owner' ? <ExportStarter wid={ws.id} /> : null}
      <DataioAdminStatus wid={ws.id} />
      <View style={{ marginTop: 8 }}>
        <Notice icon="monitor">
          {ws.role === 'owner'
            ? 'Import from Slack, export chosen channels or dates, or delete the workspace from Admin on the web. Imports and exports show their progress here.'
            : 'Import from Slack from Admin on the web. Only workspace owners can export workspace data or delete the workspace.'}
        </Notice>
      </View>
      <ManageOnWeb path={`/w/${ws.id}/admin/dataio`} title="Import & export on the web" />
    </ScrollView>
  );
}

export default function Screen() {
  return (
    <AdminOnly>
      <Data />
    </AdminOnly>
  );
}
