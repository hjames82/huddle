import React, { useEffect, useMemo, useState } from 'react';
import { FlatList, View } from 'react-native';
import { router } from 'expo-router';
import { api, errorMessage } from '../src/api';
import { useStore } from '../src/store';
import { useTheme } from '../src/theme';
import { useHuddles } from '../src/huddles/state';
import { Avatar, Button, Empty, ErrorText, Icon, ListRow, SearchField, Text, useToast } from '../src/components/ui';
import { RequireWorkspace } from '../src/components/RequireWorkspace';

/** polish: invite people to the huddle you're in — they get a call (or a push). Same rules as the web. */
function HuddleInviteScreenInner() {
  const t = useTheme();
  const toast = useToast();
  const h = useHuddles();
  const { state } = useStore();
  const ws = state.workspace!;
  const huddle = h?.call?.huddle;
  const ch = state.channels.find((c) => c.id === huddle?.channelId);
  const [eligible, setEligible] = useState<string[] | null>(null);
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!huddle) return;
    if (ch?.kind === 'public') return setEligible(Object.values(state.members).filter((m) => m.role !== 'guest').map((m) => m.userId));
    api.channelMembers(ws.id, huddle.channelId).then((r) => setEligible(r.userIds), () => setEligible([]));
  }, [ws.id, huddle?.channelId]); // eslint-disable-line react-hooks/exhaustive-deps

  const inside = new Set(huddle?.participants.map((p) => p.userId) ?? []);
  const list = useMemo(
    () =>
      Object.values(state.members)
        .filter((m) => !m.isBot && !m.deactivated && m.userId !== state.user?.id && !inside.has(m.userId) && (eligible ?? []).includes(m.userId))
        .filter((m) => !q.trim() || m.displayName.toLowerCase().includes(q.trim().toLowerCase()))
        .sort((a, b) => a.displayName.localeCompare(b.displayName)),
    [state.members, eligible, q, huddle?.participants], // eslint-disable-line react-hooks/exhaustive-deps
  );

  if (!huddle) return <Empty icon="headphones" title="You’re not in a huddle" body="Start or join one to invite people." />;

  async function ring() {
    setBusy(true);
    setErr(null);
    try {
      const r = await api.inviteToHuddle(ws.id, huddle!.id, [...picked]);
      const skipped = r.skipped.length ? ` ${r.skipped.length} couldn’t be rung.` : '';
      toast(r.rung.length ? `Ringing ${r.rung.length} ${r.rung.length === 1 ? 'person' : 'people'}.${skipped}` : `Nobody was rung.${skipped}`, 'phone-call');
      router.back();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  const toggle = (id: string) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <FlatList
        data={list}
        keyExtractor={(m) => m.userId}
        keyboardShouldPersistTaps="handled"
        initialNumToRender={20}
        ListHeaderComponent={
          <View style={{ padding: 16, gap: 10 }}>
            <Text style={{ color: t.muted, fontSize: 14, lineHeight: 20 }}>They get a call on their open apps, or a push. People in Do Not Disturb aren’t rung.</Text>
            <SearchField placeholder="Search people" value={q} onChangeText={setQ} accessibilityLabel="Search people" />
            <ErrorText>{err}</ErrorText>
          </View>
        }
        ListEmptyComponent={eligible ? <Empty icon="users" title={q ? 'No one matches' : 'Everyone’s already here'} /> : undefined}
        renderItem={({ item: m }) => {
          const on = picked.has(m.userId);
          return (
            <ListRow
              left={<Avatar name={m.displayName} url={m.avatarUrl} size={36} online={!!state.online[m.userId]} />}
              title={m.displayName}
              subtitle={m.title || null}
              onPress={() => toggle(m.userId)}
              accessibilityLabel={`${m.displayName}${on ? ', selected' : ''}`}
              right={<Icon name={on ? 'check-circle' : 'circle'} size={22} color={on ? t.accentInk : t.faint} />}
            />
          );
        }}
      />
      <View style={{ padding: 16, borderTopWidth: 1, borderTopColor: t.border }}>
        <Button icon="phone-call" title={picked.size ? `Ring ${picked.size}` : 'Ring'} disabled={!picked.size} loading={busy} onPress={ring} />
      </View>
    </View>
  );
}

/** Waits for the workspace (cold start from a link). */
export default function HuddleInviteScreen() {
  return (
    <RequireWorkspace>
      <HuddleInviteScreenInner />
    </RequireWorkspace>
  );
}
