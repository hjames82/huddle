import React, { useCallback, useEffect, useState } from 'react';
import { Alert, RefreshControl, ScrollView, View } from 'react-native';
import { router } from 'expo-router';
import { groupClientsByCompany, type Member } from '@huddle/shared';
import { api, errorMessage } from '../../src/api';
import { useStore } from '../../src/store';
import { useTheme } from '../../src/theme';
import { AdminOnly } from '../../src/components/AdminOnly';
import { Avatar, Button, Empty, ErrorText, Field, Loading, Notice, Row, SectionTitle, Sheet, SwitchRow, Text, useToast } from '../../src/components/ui';
import { readable } from '../../src/layout/adaptive';

type ClientRow = Member & { channelIds: string[] };

/** Admin → Clients: every client grouped by company, their channels, rename company, same-company toggle. */
function ClientsAdmin() {
  const t = useTheme();
  const toast = useToast();
  const { state, actions } = useStore();
  const ws = state.workspace!;
  const [rows, setRows] = useState<ClientRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [editing, setEditing] = useState<ClientRow | null>(null);
  const [company, setCompany] = useState('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(
    () =>
      api.listClients(ws.id).then(
        (r) => {
          setRows(r.companies.flatMap((g) => g.members));
          setError(null);
        },
        (e) => setError(errorMessage(e)),
      ),
    [ws.id],
  );
  useEffect(() => {
    void load();
  }, [load]);

  async function setSameCompany(v: boolean) {
    try {
      actions.dispatch({ type: 'workspace/patch', workspace: { settings: { ...ws.settings, clientsSeeSameCompany: v } } });
      await api.updateWorkspace(ws.id, { settings: { clientsSeeSameCompany: v } });
      await actions.reloadWorkspace();
    } catch (e) {
      Alert.alert('Could not save', errorMessage(e));
      void actions.reloadWorkspace().catch(() => {});
    }
  }

  async function saveCompany() {
    if (!editing) return;
    setSaving(true);
    try {
      await api.updateClient(ws.id, editing.userId, { company: company.trim() });
      setEditing(null);
      toast('Company updated');
      await load();
    } catch (e) {
      Alert.alert('Could not save', errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  const names = new Map(state.channels.map((c) => [c.id, c.name]));
  const chanOf = new Map((rows ?? []).map((m) => [m.userId, m.channelIds]));
  const groups = rows ? groupClientsByCompany(rows) : [];
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: t.bg }}
      contentContainerStyle={[{ paddingBottom: 40 }, readable()]}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => (setRefreshing(true), void load().finally(() => setRefreshing(false)))} />}
    >
      <View style={{ padding: 16, gap: 12 }}>
        <Notice icon="briefcase">Clients are guests from outside your company. They only see their client channels, your team, and people from their own company.</Notice>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {ws.settings.allowGuests ? <Button size="sm" icon="user-plus" title="Invite a client" onPress={() => router.push('/invite-client')} /> : null}
          <Button size="sm" kind="secondary" icon="briefcase" title="New client channel" onPress={() => router.push('/new-client-channel')} />
        </View>
        {!ws.settings.allowGuests ? <Notice tone="warning">Guests are turned off in this workspace, so clients can’t be invited. Turn guests on in Policies.</Notice> : null}
      </View>
      <SwitchRow
        icon="users"
        title="Same-company visibility"
        subtitle="Clients from the same company can see each other. Off: each client only sees your team and themselves."
        value={ws.settings.clientsSeeSameCompany !== false}
        onValueChange={(v) => void setSameCompany(v)}
      />
      <View style={{ paddingHorizontal: 16 }}>
        <ErrorText>{error}</ErrorText>
      </View>
      {!rows && !error ? <Loading /> : null}
      {rows && groups.length === 0 ? <Empty icon="briefcase" title="No clients yet" body="Invite a client to a client channel to get started." /> : null}
      {groups.map((g) => (
        <View key={g.company || '-'}>
          <SectionTitle>{`${g.company || 'No company'} · ${g.members.length}`}</SectionTitle>
          {g.members.map((m) => {
            const chans = (chanOf.get(m.userId) ?? []).map((id) => (names.has(id) ? `#${names.get(id)}` : 'a private channel'));
            return (
              <Row
                key={m.userId}
                title={`${m.displayName}${m.deactivated ? ' (deactivated)' : ''}`}
                subtitle={[m.email, chans.length ? chans.join(', ') : 'No channels'].filter(Boolean).join('\n')}
                left={<Avatar name={m.displayName} url={m.avatarUrl} size={32} />}
                accessibilityLabel={`${m.displayName}, change company`}
                onPress={() => {
                  setCompany(m.clientCompany ?? '');
                  setEditing(m);
                }}
                right={<Text style={{ color: t.accentInk, fontSize: 14, fontWeight: '700' }}>Company</Text>}
              />
            );
          })}
        </View>
      ))}
      <Sheet visible={!!editing} onClose={() => setEditing(null)} title={editing ? `Company for ${editing.displayName}` : undefined}>
        <View style={{ paddingHorizontal: 20, paddingBottom: 8 }}>
          <Field label="Client company" value={company} onChangeText={setCompany} placeholder="e.g. Globex" maxLength={80} autoFocus hint="Shown as “Client · Company”. Clients from the same company can see each other when that’s on." />
          <Button title="Save" onPress={() => void saveCompany()} loading={saving} />
        </View>
      </Sheet>
    </ScrollView>
  );
}

export default function Screen() {
  return (
    <AdminOnly>
      <ClientsAdmin />
    </AdminOnly>
  );
}
