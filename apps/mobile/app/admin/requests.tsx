import React, { useCallback, useState } from 'react';
import { Alert, RefreshControl, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { describeRequest, type ApprovalRequest, type ChannelRequestDetails, type InviteRequestDetails } from '@huddle/shared';
import { api, errorMessage } from '../../src/api';
import { useStore } from '../../src/store';
import { useTheme } from '../../src/theme';
import { AdminOnly } from '../../src/components/AdminOnly';
import { Avatar, Button, Empty, Field, Segmented, Sheet, Tag, Text, useToast } from '../../src/components/ui';
import { FormScroll } from '../../src/ui/keyboard';

const STATUS: Record<ApprovalRequest['status'], { label: string; tone: 'muted' | 'accent' | 'danger' }> = {
  pending: { label: 'Waiting', tone: 'accent' },
  approved: { label: 'Approved', tone: 'muted' },
  denied: { label: 'Denied', tone: 'danger' },
  cancelled: { label: 'Withdrawn', tone: 'muted' },
};

function Requests() {
  const t = useTheme();
  const { state } = useStore();
  const ws = state.workspace!;
  const toast = useToast();
  const [filter, setFilter] = useState<'pending' | 'all'>('pending');
  const [list, setList] = useState<ApprovalRequest[] | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [denying, setDenying] = useState<ApprovalRequest | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setList((await api.listRequests(ws.id, { status: filter })).requests);
    } catch (e) {
      Alert.alert('Error', errorMessage(e));
    }
  }, [ws.id, filter]);
  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  async function decide(r: ApprovalRequest, approve: boolean) {
    setBusy(r.id);
    try {
      if (approve) await api.approveRequest(ws.id, r.id);
      else await api.denyRequest(ws.id, r.id, { note });
      toast(approve ? 'Approved' : 'Denied — they’ve been told');
      setDenying(null);
      setNote('');
      await load();
    } catch (e) {
      Alert.alert('Could not do that', errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  const channelName = (id: string) => state.channels.find((c) => c.id === id)?.name ?? 'a channel';
  return (
    <>
      <FormScroll
        style={{ flex: 1, backgroundColor: t.bg }}
        contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 40 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => (setRefreshing(true), await load(), setRefreshing(false))} />}
      >
        <Text style={{ color: t.muted, fontSize: 14, lineHeight: 20 }}>
          Members can ask for a channel or an invite when they can’t do it themselves. Approving does it for them; Brokenbot tells them either way.
        </Text>
        <Segmented
          value={filter}
          onChange={setFilter}
          options={[
            { label: 'Waiting', value: 'pending' },
            { label: 'All', value: 'all' },
          ]}
        />
        {list && list.length === 0 ? <Empty icon="check-circle" title={filter === 'pending' ? 'Nothing waiting for you' : 'No requests yet'} /> : null}
        {(list ?? []).map((r) => {
          const ch = r.kind === 'channel' ? (r.details as ChannelRequestDetails) : null;
          const inv = r.kind === 'invite' ? (r.details as InviteRequestDetails) : null;
          const who = state.members[r.requesterId];
          return (
            <View key={r.id} style={{ borderWidth: 1, borderColor: t.border, borderRadius: 12, padding: 14, gap: 8, backgroundColor: t.card }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Avatar name={r.requesterName ?? 'Someone'} url={who?.avatarUrl ?? null} size={32} />
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 15, fontWeight: '700' }}>{r.requesterName ?? 'Someone'}</Text>
                  <Text style={{ color: t.muted, fontSize: 13 }}>{new Date(r.createdAt).toLocaleString()}</Text>
                </View>
                <Tag label={STATUS[r.status].label} tone={STATUS[r.status].tone} />
              </View>
              <Text style={{ fontSize: 15 }}>{describeRequest(r)}</Text>
              {ch?.purpose ? <Text style={{ color: t.muted, fontSize: 14 }}>{`Purpose: ${ch.purpose}`}</Text> : null}
              {inv?.role === 'guest' ? (
                <Text style={{ color: t.muted, fontSize: 14 }}>
                  {`Channels: ${inv.channelIds.map((id) => `#${channelName(id)}`).join(', ')} · ${inv.guestExpiresAt ? `until ${new Date(inv.guestExpiresAt).toLocaleDateString()}` : 'no expiry'}`}
                </Text>
              ) : null}
              {r.reason ? <Text style={{ color: t.muted, fontSize: 14 }}>{`Why: ${r.reason}`}</Text> : null}
              {r.status === 'approved' || r.status === 'denied' ? (
                <Text style={{ color: t.muted, fontSize: 13 }}>{`${r.status === 'approved' ? 'Approved' : 'Denied'} by ${r.decidedByName ?? 'an admin'}${r.decisionNote ? ` — “${r.decisionNote}”` : ''}`}</Text>
              ) : null}
              {r.status === 'pending' ? (
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <View style={{ flex: 1 }}>
                    <Button kind="secondary" size="sm" title="Deny…" onPress={() => setDenying(r)} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Button size="sm" icon="check" title="Approve" loading={busy === r.id} onPress={() => decide(r, true)} />
                  </View>
                </View>
              ) : null}
            </View>
          );
        })}
      </FormScroll>
      <Sheet visible={!!denying} onClose={() => setDenying(null)} title="Deny request">
        <View style={{ padding: 16 }}>
          <Text style={{ color: t.muted, marginBottom: 10 }}>{denying ? describeRequest(denying) : ''}</Text>
          <Field label="Note (optional)" value={note} onChangeText={setNote} multiline placeholder="Brokenbot sends them this" />
          <Button kind="danger" title="Deny request" loading={!!denying && busy === denying.id} onPress={() => denying && decide(denying, false)} />
        </View>
      </Sheet>
    </>
  );
}

export default function Screen() {
  return (
    <AdminOnly>
      <Requests />
    </AdminOnly>
  );
}
