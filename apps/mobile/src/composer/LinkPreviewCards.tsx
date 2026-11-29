import React, { useState } from 'react';
import { Alert, Image, Linking, Pressable, StyleSheet, View } from 'react-native';
import { Text } from '../ui/Text';
import { canRemoveLinkPreview, type Message } from '@huddle/shared';
import { api, errorMessage } from '../api';
import { useStore } from '../store';
import { useTheme } from '../theme';
import { Icon } from '../ui/Icon';

/** Link preview cards under a message; the author can remove one with ✕. */
export function LinkPreviewCards({ message }: { message: Message }) {
  const t = useTheme();
  const { state, actions } = useStore();
  const [broken, setBroken] = useState<Record<string, boolean>>({});
  const previews = message.previews ?? [];
  if (!previews.length || !state.workspace) return null;
  const canRemove = canRemoveLinkPreview(state.user?.id ?? '', message);
  const wid = state.workspace.id;

  async function remove(url: string) {
    try {
      const r = await api.removeLinkPreview(wid, message.id, url);
      actions.dispatch({ type: 'message', message: r.message });
    } catch (e) {
      Alert.alert('Could not remove preview', errorMessage(e));
    }
  }

  return (
    <View style={{ gap: 6, marginTop: 6 }}>
      {previews.map((p) => (
        <Pressable
          key={p.url}
          onPress={() => Linking.openURL(p.url)}
          accessibilityRole="link"
          accessibilityLabel={`${p.siteName}: ${p.title}`}
          style={({ pressed }) => [s.card, { borderLeftColor: t.borderStrong }, pressed && { backgroundColor: t.surface }]}
        >
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 13, fontWeight: '900' }} numberOfLines={1}>
              {p.siteName}
            </Text>
            <Text style={{ color: t.link, fontWeight: '700', fontSize: 15, lineHeight: 21 }} numberOfLines={2}>
              {p.title || p.url}
            </Text>
            {p.description ? (
              <Text style={{ fontSize: 15, lineHeight: 21 }} numberOfLines={3}>
                {p.description}
              </Text>
            ) : null}
          </View>
          {p.imageUrl && !broken[p.url] ? (
            <Image source={{ uri: p.imageUrl }} style={s.img} onError={() => setBroken((b) => ({ ...b, [p.url]: true }))} accessibilityIgnoresInvertColors />
          ) : null}
          {canRemove ? (
            <Pressable onPress={() => remove(p.url)} hitSlop={10} accessibilityLabel={`Remove preview of ${p.siteName}`} style={s.x}>
              <Icon name="x" size={16} color={t.muted} />
            </Pressable>
          ) : null}
        </Pressable>
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  card: { flexDirection: 'row', gap: 10, borderLeftWidth: 4, paddingLeft: 12, paddingVertical: 2, paddingRight: 32, maxWidth: 520 },
  img: { width: 64, height: 64, borderRadius: 8 },
  x: { position: 'absolute', top: 0, right: 0, width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
});
