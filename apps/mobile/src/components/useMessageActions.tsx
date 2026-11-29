import React, { useCallback, useState } from 'react';
import { Alert } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { canDeleteMessage, canEditMessage, QUICK_REACTIONS, type Channel, type Message } from '@huddle/shared';
import { api, errorMessage } from '../api';
import { useStore } from '../store';
import { plainText } from '../notifications';
import { ActionSheet, type SheetAction } from './ActionSheet';
import { EmojiPickerSheet } from '../composer/EmojiPickerSheet';

/**
 * Long-press menu for a message. Every option is gated by the shared permission
 * helpers and the workspace's feature switches, so people only see what they can do.
 */
export function useMessageActions(channel: Channel | undefined, opts: { onReply?: (m: Message) => void }) {
  const { state, actions } = useStore();
  const [target, setTarget] = useState<Message | null>(null);
  const [editing, setEditing] = useState<Message | null>(null);
  /** Message the full emoji picker is open for. */
  const [reactTo, setReactTo] = useState<Message | null>(null);
  const ws = state.workspace;
  const meId = state.user?.id ?? '';

  const toggleReaction = useCallback(
    async (m: Message, emoji: string) => {
      if (!ws) return;
      try {
        const { reactions } = await api.toggleReaction(ws.id, m.id, emoji);
        actions.dispatch({ type: 'reactions', messageId: m.id, reactions });
      } catch (e) {
        Alert.alert('Could not react', errorMessage(e));
      }
    },
    [ws, actions],
  );

  const sheetActions: SheetAction[] = [];
  if (target && ws && channel) {
    const s = ws.settings;
    const member = !!channel.isMember;
    if (s.features.reactions && member) {
      // Wait for the action sheet to finish closing: iOS can't present two modals at once.
      sheetActions.push({ label: 'Add reaction…', onPress: () => setTimeout(() => setReactTo(target), 400) });
    }
    if (s.features.threads && !target.parentId && opts.onReply) {
      sheetActions.push({ label: 'Reply in thread', onPress: () => opts.onReply!(target) });
    }
    if (target.body) {
      sheetActions.push({ label: 'Copy text', onPress: () => void Clipboard.setStringAsync(plainText(target.body, state.members)) });
    }
    sheetActions.push({
      label: target.saved ? 'Remove from saved' : 'Save for later',
      onPress: async () => {
        try {
          await api.setSaved(ws.id, target.id, !target.saved);
          actions.dispatch({ type: 'message/patch', id: target.id, patch: { saved: !target.saved } });
        } catch (e) {
          Alert.alert('Error', errorMessage(e));
        }
      },
    });
    if (s.features.pins && member && ws.role !== 'guest') {
      sheetActions.push({
        label: target.pinned ? 'Unpin from channel' : 'Pin to channel',
        onPress: () =>
          api
            .setPinned(ws.id, target.id, !target.pinned)
            .then(() => actions.dispatch({ type: 'message/patch', id: target.id, patch: { pinned: !target.pinned } }))
            .catch((e) => Alert.alert('Error', errorMessage(e))),
      });
    }
    if (target.body && canEditMessage(meId, target, s)) {
      sheetActions.push({ label: 'Edit message', onPress: () => setEditing(target) });
    }
    if (canDeleteMessage(ws.role, meId, target, s)) {
      sheetActions.push({
        label: 'Delete message',
        destructive: true,
        onPress: () =>
          Alert.alert('Delete message?', 'This can’t be undone.', [
            { text: 'Cancel', style: 'cancel' },
            {
              text: 'Delete',
              style: 'destructive',
              onPress: () =>
                api
                  .deleteMessage(ws.id, target.id)
                  .then(() => actions.dispatch({ type: 'message/remove', channelId: target.channelId, messageId: target.id, parentId: target.parentId }))
                  .catch((e) => Alert.alert('Error', errorMessage(e))),
            },
          ]),
      });
    }
  }

  const reactionsEnabled = !!ws?.settings.features.reactions && !!channel?.isMember;
  const sheet = (
    <>
      <ActionSheet
        visible={!!target}
        onClose={() => setTarget(null)}
        emojis={reactionsEnabled ? QUICK_REACTIONS : undefined}
        onEmoji={(e) => target && void toggleReaction(target, e)}
        actions={sheetActions}
      />
      <EmojiPickerSheet
        visible={!!reactTo}
        title="Reactions"
        onClose={() => setReactTo(null)}
        onPick={(e) => reactTo && void toggleReaction(reactTo, e)}
      />
    </>
  );

  return { open: setTarget, sheet, editing, setEditing, toggleReaction, reactionsEnabled };
}
