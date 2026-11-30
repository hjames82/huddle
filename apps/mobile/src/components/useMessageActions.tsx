import React, { useCallback, useState } from 'react';
import { Alert } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { canDeleteMessage, canEditMessage, formatWhen, QUICK_REACTIONS, REMINDER_PRESETS, type Channel, type Message } from '@huddle/shared';
import { api, errorMessage } from '../api';
import { useStore } from '../store';
import { plainText } from '../notifications';
import { ActionSheet, type SheetAction } from './ActionSheet';
import { threadSheetActions } from '../threads';
import { afterSheet, WhenModal } from './CommandBits';
import { useOptionalCommands } from '../commands';
import { EmojiPickerSheet } from '../composer/EmojiPickerSheet';
import { useToast } from '../ui/Toast';
import { MessagePreview } from './MessagePreview';
import { useChanMessageActions } from '../chan';

/**
 * Long-press menu for a message. Every option is gated by the shared permission
 * helpers and the workspace's feature switches, so people only see what they can do.
 */
export function useMessageActions(
  channel: Channel | undefined,
  opts: { onReply?: (m: Message) => void; onMarkedUnread?: (m: Message, lastReadAt: string) => void },
) {
  const { state, actions } = useStore();
  const [target, setTarget] = useState<Message | null>(null);
  const [editing, setEditing] = useState<Message | null>(null);
  const [remindFor, setRemindFor] = useState<Message | null>(null);
  const [remindCustom, setRemindCustom] = useState<Message | null>(null);
  const cx = useOptionalCommands();
  /** Message the full emoji picker is open for. */
  const [reactTo, setReactTo] = useState<Message | null>(null);
  const ws = state.workspace;
  const meId = state.user?.id ?? '';
  const toast = useToast();
  // chan: edit history + re-tag after posting.
  const chan = useChanMessageActions((m) => actions.dispatch({ type: 'message/patch', id: m.id, patch: { intent: m.intent ?? null } }));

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
    }
    if (s.features.threads && !target.parentId && opts.onReply) {
      sheetActions.push({ label: 'Reply in thread', icon: 'message-square', onPress: () => opts.onReply!(target) });
    }
    if (target.body) {
      sheetActions.push({ label: 'Copy text', icon: 'copy', onPress: () => void Clipboard.setStringAsync(plainText(target.body, state.members)).then(() => toast('Copied')) });
    }
    if (cx) sheetActions.push({ label: 'Remind me about this', icon: 'clock', onPress: () => afterSheet(() => setRemindFor(target)) });
    sheetActions.push({
      label: target.saved ? 'Remove from Later' : 'Save for later',
      icon: 'bookmark',
      onPress: async () => {
        try {
          await api.setSaved(ws.id, target.id, !target.saved);
          actions.dispatch({ type: 'message/patch', id: target.id, patch: { saved: !target.saved } });
          toast(target.saved ? 'Removed from Later' : 'Saved for later', 'bookmark');
        } catch (e) {
          Alert.alert('Error', errorMessage(e));
        }
      },
    });
    sheetActions.push(...threadSheetActions(target, ws, channel, opts.onMarkedUnread, toast));
    if (s.features.pins && member && ws.role !== 'guest') {
      sheetActions.push({
        label: target.pinned ? 'Unpin from channel' : 'Pin to channel',
        icon: 'map-pin',
        onPress: () =>
          api
            .setPinned(ws.id, target.id, !target.pinned)
            .then(() => actions.dispatch({ type: 'message/patch', id: target.id, patch: { pinned: !target.pinned } }))
            .catch((e) => Alert.alert('Error', errorMessage(e))),
      });
    }
    if (target.body && canEditMessage(meId, target, s)) {
      sheetActions.push({ label: 'Edit message', icon: 'edit-2', onPress: () => setEditing(target) });
    }
    sheetActions.push(...chan.actionsFor(target, member));
    if (canDeleteMessage(ws.role, meId, target, s)) {
      sheetActions.push({
        label: 'Delete message',
        icon: 'trash-2',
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
  const remind = async (m: Message, at: Date) => {
    if (!ws || !cx) return;
    try {
      const { reminder } = await api.createReminder(ws.id, { messageId: m.id, remindAt: at.toISOString() });
      cx.upsertReminder(reminder);
      toast(`Reminder set for ${formatWhen(reminder.remindAt)}`, 'clock');
    } catch (e) {
      Alert.alert('Could not set reminder', errorMessage(e));
    }
  };

  const sheet = (
    <>
      <ActionSheet
        visible={!!target}
        onClose={() => setTarget(null)}
        header={target ? <MessagePreview message={target} /> : null}
        emojis={reactionsEnabled ? QUICK_REACTIONS : undefined}
        onEmoji={(e) => target && void toggleReaction(target, e)}
        // Wait for the action sheet to finish closing: iOS can't present two modals at once.
        onMoreEmoji={() => target && afterSheet(() => setReactTo(target))}
        actions={sheetActions}
      />
      <ActionSheet
        visible={!!remindFor}
        onClose={() => setRemindFor(null)}
        title="Remind me about this"
        actions={[
          ...REMINDER_PRESETS.map((p) => ({ label: p.label, onPress: () => remindFor && void remind(remindFor, p.at(new Date(), cx?.tz ?? 'UTC')) })),
          { label: 'Custom…', onPress: () => afterSheet(() => setRemindCustom(remindFor)) },
        ]}
      />
      <WhenModal
        visible={!!remindCustom}
        title="Remind me about this"
        confirmLabel="Set reminder"
        onPick={(d) => (remindCustom ? remind(remindCustom, d) : undefined)}
        onClose={() => setRemindCustom(null)}
      />
      {chan.sheets}
      <EmojiPickerSheet
        visible={!!reactTo}
        title="Reactions"
        onClose={() => setReactTo(null)}
        onPick={(e) => reactTo && void toggleReaction(reactTo, e)}
      />
    </>
  );

  return { open: setTarget, react: setReactTo, sheet, editing, setEditing, toggleReaction, reactionsEnabled };
}
