import React, { useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { formatWhen, type SummaryResult, type SummaryScope } from '@huddle/shared';
import { api, errorMessage } from '../api';
import { useStore } from '../store';
import { useInbox } from '../inbox';
import { useTheme } from '../theme';
import { Text } from '../ui/Text';
import { Sheet } from '../ui/Sheet';
import { IconButton, PillButton } from '../ui/primitives';
import { HeaderAction } from '../ui/Header';
import { MessageBody } from './MessageBody';

/** Loads and shows one AI summary, rendered with the regular message formatter (plain markup). */
export function SummaryView({ scope }: { scope: SummaryScope }) {
  const t = useTheme();
  const { state } = useStore();
  const wid = state.workspace?.id;
  const [res, setRes] = useState<SummaryResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const key = JSON.stringify(scope);
  useEffect(() => {
    if (!wid) return;
    let live = true;
    setRes(null);
    setErr(null);
    api
      .summarize(wid, scope)
      .then((r) => live && setRes(r))
      .catch((e) => live && setErr(errorMessage(e)));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wid, key]);

  if (err) return <Text style={{ color: t.danger, fontSize: 15, paddingVertical: 8 }}>{err}</Text>;
  if (!res)
    return (
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 16 }} accessibilityLiveRegion="polite">
        <ActivityIndicator color={t.accentInk} />
        <Text style={{ color: t.muted, fontSize: 15 }}>Reading the conversation…</Text>
      </View>
    );
  return (
    <View>
      <View style={{ opacity: res.refused ? 0.8 : 1 }}>
        <MessageBody body={res.summary} members={state.members} meId={state.user?.id} workspaceId={wid} />
      </View>
      <Text style={{ color: t.muted, fontSize: 13, lineHeight: 18, marginTop: 12, paddingTop: 10, borderTopWidth: 1, borderTopColor: t.border }}>
        {res.messageCount > 0
          ? `${res.messageCount} message${res.messageCount === 1 ? '' : 's'}${
              res.window === 'unread' ? ' you haven’t read' : res.window === 'recent' ? ' from the last 24 hours' : ' in this thread'
            }${res.truncated ? ' (only the most recent ones)' : ''} · `
          : ''}
        Summarized by Claude {formatWhen(res.generatedAt)}. AI can make mistakes — check the messages for anything important.
      </Text>
    </View>
  );
}

export function SummarySheet({ visible, onClose, scope, title }: { visible: boolean; onClose: () => void; scope: SummaryScope; title: string }) {
  return (
    <Sheet visible={visible} onClose={onClose} title={title}>
      <View style={{ paddingHorizontal: 20, paddingBottom: 12 }}>{visible ? <SummaryView scope={scope} /> : null}</View>
    </Sheet>
  );
}

/** Header action for channel / thread screens. Renders nothing when AI summaries aren't available. */
export function SummarizeAction({ scope, title, variant }: { scope: SummaryScope; title: string; variant?: 'pill' | 'header' }) {
  const { ai } = useInbox();
  const [open, setOpen] = useState(false);
  if (!ai.enabled) return null;
  return (
    <>
      {variant === 'header' ? (
        <HeaderAction icon="zap" title="Summarize" accessibilityLabel={scope.scope === 'thread' ? 'Summarize this thread' : 'Summarize unread messages'} onPress={() => setOpen(true)} />
      ) : variant === 'pill' ? (
        <PillButton icon="zap" label="Summarize" accessibilityLabel={scope.scope === 'thread' ? 'Summarize this thread' : 'Summarize unread messages'} onPress={() => setOpen(true)} />
      ) : (
        <IconButton icon="zap" tone="frame" accessibilityLabel={scope.scope === 'thread' ? 'Summarize this thread' : 'Summarize unread messages'} onPress={() => setOpen(true)} />
      )}
      <SummarySheet visible={open} onClose={() => setOpen(false)} scope={scope} title={title} />
    </>
  );
}
