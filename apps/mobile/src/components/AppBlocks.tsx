import React, { useState } from 'react';
import { Image, Linking, Pressable, StyleSheet, View } from 'react-native';
import type { ButtonElement, Member, MessageBlock, StaticSelectElement, TextObject } from '@huddle/shared';
import { api, errorMessage } from '../api';
import { useTheme } from '../theme';
import { Text } from '../ui/Text';
import { Chip } from '../ui/primitives';
import { useToast } from '../ui/Toast';
import { MessageBody } from './MessageBody';
import { openWorkflowForm } from '../workflows';

/**
 * Block Kit-lite for app messages on mobile: header, section (text, fields, button/image accessory),
 * actions (buttons; selects as a row of chips), context, divider, image. Taps send the block action
 * to the app through the server, exactly like the web.
 */
export function AppBlocks({
  blocks,
  workspaceId,
  messageId,
  ephemeralId,
  members,
  meId,
  interactive = true,
}: {
  blocks: MessageBlock[];
  workspaceId: string;
  messageId?: string;
  ephemeralId?: string;
  members: Record<string, Member>;
  meId?: string;
  interactive?: boolean;
}) {
  const t = useTheme();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [picked, setPicked] = useState<Record<string, string>>({});

  async function act(actionId: string, blockId: string | undefined, value?: string) {
    setBusy(actionId);
    try {
      const r = await api.appAction(workspaceId, { messageId, ephemeralId, actionId, blockId: blockId ?? null, value: value ?? null });
      if (!r.ok) toast(r.error ?? 'The app didn’t respond', 'alert-circle');
      else if (r.workflowForm) openWorkflowForm(r.workflowForm.runId, r.workflowForm.stepId); // workflows: "Fill out form"
    } catch (e) {
      toast(errorMessage(e), 'alert-circle');
    } finally {
      setBusy(null);
    }
  }

  const text = (o: TextObject) => (o.type === 'plain_text' ? <Text style={{ fontSize: 15 }}>{o.text}</Text> : <MessageBody body={o.text} members={members} meId={meId} workspaceId={workspaceId} />);
  const button = (b: ButtonElement, blockId?: string) => {
    const primary = b.style === 'primary';
    const danger = b.style === 'danger';
    return (
      <Pressable
        key={b.actionId}
        accessibilityRole="button"
        accessibilityLabel={b.text}
        disabled={!interactive || busy !== null}
        onPress={() => {
          if (b.url) Linking.openURL(b.url).catch(() => {});
          act(b.actionId, blockId, b.value);
        }}
        style={({ pressed }) => [
          s.btn,
          { borderColor: primary ? t.accent : danger ? t.danger : t.borderStrong, backgroundColor: primary ? t.accent : 'transparent', opacity: pressed || busy === b.actionId ? 0.6 : 1 },
        ]}
      >
        <Text style={{ fontWeight: '700', fontSize: 14, color: primary ? t.onAccent : danger ? t.danger : t.text }}>{b.text}</Text>
      </Pressable>
    );
  };
  const select = (sel: StaticSelectElement, blockId?: string) => (
    <View key={sel.actionId} style={{ gap: 4, width: '100%' }}>
      {sel.placeholder ? <Text style={{ color: t.muted, fontSize: 12 }}>{sel.placeholder}</Text> : null}
      <View style={s.wrap}>
        {sel.options.map((o) => (
          <Chip
            key={o.value}
            label={o.text}
            selected={(picked[sel.actionId] ?? sel.initialOption?.value) === o.value}
            onPress={interactive ? () => (setPicked((p) => ({ ...p, [sel.actionId]: o.value })), act(sel.actionId, blockId, o.value)) : undefined}
          />
        ))}
      </View>
    </View>
  );

  return (
    <View style={{ gap: 6, marginTop: 2 }}>
      {blocks.map((b, i) => {
        const key = b.blockId ?? `b${i}`;
        switch (b.type) {
          case 'header':
            return (
              <Text key={key} style={{ fontWeight: '900', fontSize: 17 }} accessibilityRole="header">
                {b.text}
              </Text>
            );
          case 'divider':
            return <View key={key} style={{ height: StyleSheet.hairlineWidth, backgroundColor: t.border, marginVertical: 4 }} />;
          case 'image':
            return (
              <View key={key} style={{ gap: 4 }}>
                {b.title ? <Text style={{ color: t.muted, fontSize: 13 }}>{b.title}</Text> : null}
                <Image source={{ uri: b.imageUrl }} accessibilityLabel={b.altText} style={{ width: '100%', aspectRatio: 16 / 9, borderRadius: 8, backgroundColor: t.surface }} resizeMode="cover" />
              </View>
            );
          case 'context':
            return (
              <View key={key} style={[s.wrap, { alignItems: 'center' }]}>
                {b.elements.map((e, j) =>
                  'imageUrl' in e ? (
                    <Image key={j} source={{ uri: e.imageUrl }} accessibilityLabel={e.altText} style={{ width: 16, height: 16, borderRadius: 4 }} />
                  ) : (
                    <Text key={j} style={{ color: t.muted, fontSize: 12 }}>
                      {e.text}
                    </Text>
                  ),
                )}
              </View>
            );
          case 'actions':
            return (
              <View key={key} style={s.wrap}>
                {b.elements.map((e) => (e.type === 'button' ? button(e, b.blockId) : select(e, b.blockId)))}
              </View>
            );
          case 'section':
            return (
              <View key={key} style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start' }}>
                <View style={{ flex: 1, gap: 4 }}>
                  {b.text ? text(b.text) : null}
                  {b.fields?.length ? <View style={{ gap: 4 }}>{b.fields.map((f, j) => <View key={j}>{text(f)}</View>)}</View> : null}
                </View>
                {b.accessory?.type === 'button' ? button(b.accessory, b.blockId) : null}
                {b.accessory?.type === 'image' ? <Image source={{ uri: b.accessory.imageUrl }} accessibilityLabel={b.accessory.altText} style={{ width: 56, height: 56, borderRadius: 8 }} /> : null}
              </View>
            );
          default:
            return null;
        }
      })}
    </View>
  );
}

/** Emoji tile used as an app's avatar. */
export function AppAvatar({ emoji, color, size = 36 }: { emoji?: string | null; color?: string | null; size?: number }) {
  const t = useTheme();
  return (
    <View style={{ width: size, height: size, borderRadius: size * 0.22, backgroundColor: color ?? t.chip, alignItems: 'center', justifyContent: 'center' }} accessibilityElementsHidden>
      <Text style={{ fontSize: size * 0.58 }}>{emoji || '🤖'}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  btn: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 7 },
});
