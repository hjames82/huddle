import React, { useState } from 'react';
import { Alert, FlatList, Pressable, View } from 'react-native';
import { SCOPES, type InstalledAppRow } from '@huddle/shared';
import { api, errorMessage } from '../../src/api';
import { useStore } from '../../src/store';
import { useTheme } from '../../src/theme';
import { AdminOnly } from '../../src/components/AdminOnly';
import { AppAvatar } from '../../src/components/AppBlocks';
import { ActionSheet, Empty, ErrorText, Icon, Notice, Tag, Text } from '../../src/components/ui';
import { ManageOnWeb, useLoad } from '../../src/polish/bits';

const STATUS: Record<string, { label: string; tone: 'accent' | 'muted' | 'danger' }> = {
  active: { label: 'On', tone: 'accent' },
  pending: { label: 'Waiting for approval', tone: 'muted' },
  disabled: { label: 'Turned off', tone: 'danger' },
};

/** polish: Admin → Apps — approve, turn off or uninstall installed apps (build and tokens stay on the web). */
function AppsAdmin() {
  const t = useTheme();
  const { state } = useStore();
  const ws = state.workspace!;
  const { data, error, setError, reload } = useLoad(() => api.adminApps(ws.id), [ws.id]);
  const [open, setOpen] = useState<InstalledAppRow | null>(null);

  async function run(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      await reload();
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  const uninstall = (r: InstalledAppRow) =>
    Alert.alert(`Uninstall ${r.app.name}?`, 'Its bot leaves every conversation and its tokens stop working. Messages it posted stay.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Uninstall', style: 'destructive', onPress: () => void run(() => api.uninstallApp(ws.id, r.installation.id)) },
    ]);

  return (
    <>
      <FlatList
        style={{ flex: 1, backgroundColor: t.bg }}
        data={data?.apps ?? []}
        keyExtractor={(r) => r.installation.id}
        ListHeaderComponent={
          <View>
            <Notice icon="grid">{data?.thirdPartyAllowed === false ? 'This server only allows apps built in this workspace.' : 'Apps installed in this workspace. Tap one to turn it off or uninstall it.'}</Notice>
            {error ? (
              <View style={{ paddingHorizontal: 16 }}>
                <ErrorText>{error}</ErrorText>
              </View>
            ) : null}
          </View>
        }
        ListEmptyComponent={data ? <Empty icon="grid" title="No apps installed" body="Apps post updates, answer slash commands and add buttons to messages." /> : undefined}
        ListFooterComponent={<ManageOnWeb path={`/w/${ws.id}/admin/apps`} title="Tokens and app settings on the web" />}
        renderItem={({ item: r }) => {
          const st = STATUS[r.installation.status] ?? STATUS.active;
          return (
            <Pressable
              onPress={() => setOpen(r)}
              accessibilityRole="button"
              accessibilityLabel={`${r.app.name}, ${st.label}. App actions`}
              style={({ pressed }) => ({ flexDirection: 'row', gap: 12, paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: t.border, backgroundColor: pressed ? t.surface : undefined })}
            >
              <AppAvatar emoji={r.app.iconEmoji} color={r.app.iconColor} size={40} />
              <View style={{ flex: 1, gap: 2 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <Text style={{ fontWeight: '900', fontSize: 16 }}>{r.app.name}</Text>
                  <Tag label={st.label} tone={st.tone} />
                  {r.external ? <Tag label="External" /> : null}
                </View>
                <Text style={{ color: t.muted, fontSize: 12 }}>
                  {r.installation.scopes.length ? r.installation.scopes.map((s) => SCOPES[s] ?? s).join(' · ') : 'No permissions'}
                </Text>
                <Text style={{ color: t.muted, fontSize: 12 }}>
                  {r.installation.installedByName ? `Installed by ${r.installation.installedByName}` : 'Installed'}
                  {r.installation.lastActivityAt ? ` · active ${new Date(r.installation.lastActivityAt).toLocaleDateString()}` : ''}
                </Text>
              </View>
              <Icon name="more-horizontal" size={20} color={t.muted} />
            </Pressable>
          );
        }}
      />
      <ActionSheet
        visible={!!open}
        onClose={() => setOpen(null)}
        title={open?.app.name}
        actions={
          open
            ? [
                open.installation.status === 'active'
                  ? { label: 'Turn off', icon: 'pause-circle' as const, onPress: () => void run(() => api.setAppInstallStatus(ws.id, open.installation.id, 'disabled')) }
                  : { label: open.installation.status === 'pending' ? 'Approve' : 'Turn back on', icon: 'play-circle' as const, onPress: () => void run(() => api.setAppInstallStatus(ws.id, open.installation.id, 'active')) },
                { label: 'Uninstall', icon: 'trash-2' as const, destructive: true, onPress: () => uninstall(open) },
              ]
            : []
        }
      />
    </>
  );
}

export default function Screen() {
  return (
    <AdminOnly>
      <AppsAdmin />
    </AdminOnly>
  );
}
