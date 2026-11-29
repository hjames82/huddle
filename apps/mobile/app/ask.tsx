import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, FlatList, KeyboardAvoidingView, Platform, View } from 'react-native';
import { ASK_MAX_QUESTION, type AskRun, type AssistantInfo } from '@huddle/shared';
import { api, errorMessage } from '../src/api';
import { useStore } from '../src/store';
import { useTheme } from '../src/theme';
import { subscribe } from '../src/bus';
import { ActionSheet, Button, Empty, ErrorText, Icon, Text, TextInput } from '../src/components/ui';
import { MessageBody } from '../src/components/MessageBody';

const TOOL_LABELS: Record<string, string> = {
  search_messages: 'Searched messages',
  list_channels: 'Listed conversations',
  read_channel: 'Read a conversation',
  read_thread: 'Read a thread',
};

/** Ask Huddle AI: ask a question, watch the answer arrive, share it to a conversation. Answers are private. */
export default function AskScreen() {
  const t = useTheme();
  const { state } = useStore();
  const wid = state.workspace?.id;
  const [info, setInfo] = useState<AssistantInfo | null>(null);
  const [runs, setRuns] = useState<AskRun[] | null>(null);
  const [q, setQ] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sharing, setSharing] = useState<AskRun | null>(null);
  const list = useRef<FlatList<AskRun>>(null);

  const load = useCallback(async () => {
    if (!wid) return;
    const [i, h] = await Promise.all([api.assistantInfo(wid), api.askHistory(wid)]);
    setInfo(i);
    setRuns([...h.runs].reverse());
  }, [wid]);
  useEffect(() => {
    load().catch((e) => setError(errorMessage(e)));
  }, [load]);
  useEffect(
    () =>
      subscribe('ask.updated', (p: { workspaceId: string; run: AskRun }) => {
        if (p.workspaceId !== wid) return;
        setRuns((l) => (l ? (l.some((r) => r.id === p.run.id) ? l.map((r) => (r.id === p.run.id ? p.run : r)) : [...l, p.run]) : l));
      }),
    [wid],
  );

  const running = runs?.some((r) => r.status === 'running');
  async function submit() {
    const question = q.trim();
    if (!wid || !question || busy) return;
    setBusy(true);
    setError(null);
    try {
      const { run } = await api.ask(wid, { question });
      setRuns((l) => [...(l ?? []).filter((r) => r.id !== run.id), run]);
      setQ('');
      setTimeout(() => list.current?.scrollToEnd({ animated: true }), 50);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const targets = state.channels.filter((c) => c.isMember && !c.isArchived && (c.kind === 'public' || c.kind === 'private')).slice(0, 12);

  if (info && !info.available)
    return (
      <View style={{ flex: 1, backgroundColor: t.bg, padding: 16 }}>
        <Empty icon="cpu" title="Huddle AI isn’t available" body={info.reason === 'disabled' ? 'An admin turned it off in this workspace.' : 'An admin needs to add an Anthropic API key first.'} />
      </View>
    );

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: t.bg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={90}>
      <FlatList
        ref={list}
        data={runs ?? []}
        keyExtractor={(r) => r.id}
        contentContainerStyle={{ padding: 16, gap: 16, flexGrow: 1 }}
        onContentSizeChange={() => list.current?.scrollToEnd({ animated: false })}
        ListEmptyComponent={
          runs ? (
            <Empty
              icon="message-circle"
              title="Ask about your conversations"
              body={`“What did we decide about the launch?” Huddle AI only sees conversations you can see${info?.remote.length ? `, plus ${info.remote.map((r) => r.name).join(', ')}` : ''}. Answers are only visible to you.`}
            />
          ) : undefined
        }
        renderItem={({ item: r }) => (
          <View style={{ gap: 8 }}>
            <View style={{ alignSelf: 'flex-end', maxWidth: '88%', backgroundColor: t.accentSoft, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8 }}>
              <Text style={{ fontSize: 15 }}>{r.question}</Text>
            </View>
            <View style={{ borderWidth: 1, borderColor: t.border, borderRadius: 12, padding: 12, gap: 6, backgroundColor: t.card }} accessibilityLiveRegion="polite">
              {r.status === 'running' || r.toolsUsed.length ? (
                <Text style={{ color: t.muted, fontSize: 12 }}>
                  {[r.status === 'running' ? (r.answer ? 'Writing…' : 'Thinking…') : null, ...r.toolsUsed.map((x) => TOOL_LABELS[x] ?? x)].filter(Boolean).join(' · ')}
                </Text>
              ) : null}
              {r.answer ? <MessageBody body={r.answer} members={state.members} meId={state.me?.userId} workspaceId={wid} /> : null}
              {r.status === 'error' || r.status === 'refused' ? (
                <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
                  <Icon name="alert-triangle" size={14} color={t.muted} />
                  <Text style={{ color: t.muted, flex: 1 }}>{r.error}</Text>
                </View>
              ) : null}
              {r.status === 'done' ? (
                <View style={{ flexDirection: 'row', gap: 8, marginTop: 4 }}>
                  <Button size="sm" kind="secondary" icon="share" title="Share to channel" onPress={() => setSharing(r)} />
                </View>
              ) : null}
            </View>
          </View>
        )}
      />
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8, padding: 12, borderTopWidth: 1, borderTopColor: t.border }}>
        <View style={{ flex: 1 }}>
          <ErrorText>{error}</ErrorText>
          <TextInput
            value={q}
            onChangeText={setQ}
            placeholder="Ask a question…"
            accessibilityLabel="Question for Huddle AI"
            multiline
            maxLength={ASK_MAX_QUESTION}
            style={{ minHeight: 44, maxHeight: 140, borderWidth: 1, borderColor: t.inputBorder, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, color: t.text, fontSize: 16 }}
          />
        </View>
        <Button title="Ask" icon="send" onPress={submit} disabled={!q.trim() || busy || !!running} loading={busy} />
      </View>
      <ActionSheet
        visible={!!sharing}
        onClose={() => setSharing(null)}
        title="Share to"
        actions={targets.map((c) => ({
          label: `#${c.name}`,
          icon: c.kind === 'private' ? 'lock' : 'hash',
          onPress: () => {
            const run = sharing;
            setSharing(null);
            if (!run || !wid) return;
            api
              .shareAsk(wid, run.id, { channelId: c.id })
              .then(() => Alert.alert('Shared', `Posted to #${c.name}.`))
              .catch((e) => Alert.alert('Couldn’t share', errorMessage(e)));
          },
        }))}
      />
    </KeyboardAvoidingView>
  );
}
