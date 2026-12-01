import React, { useCallback, useEffect, useState } from 'react';
import { AppState, Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { Announcement } from '@huddle/shared';
import { api } from '../api';
import { useStore } from '../store';
import { mix, useTheme } from '../theme';
import { subscribe } from '../bus';
import { Icon } from '../ui/Icon';
import { Text } from '../ui/Text';

/**
 * platform: the platform-wide announcement (set by the people who run the server), shown above
 * the tabs. Dismissing it hides it on all your devices until it changes. Plain text only.
 * `edge="top"`: it sits at the top of the window and pads the top and side safe areas itself.
 */
export function AnnouncementBanner({ edge }: { edge?: 'top' } = {}) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { state } = useStore();
  const [a, setA] = useState<Announcement | null>(null);
  const load = useCallback(() => {
    api
      .announcement()
      .then((r) => setA(r.announcement))
      .catch(() => {});
  }, []);
  useEffect(() => {
    if (!state.user) return;
    load();
    const sub = AppState.addEventListener('change', (st) => st === 'active' && load());
    const off = subscribe('platform.announcement', load);
    return () => {
      sub.remove();
      off();
    };
  }, [load, state.user]);
  if (!a) return null;
  const bg = a.level === 'info' ? t.accentSoft : a.level === 'warning' ? t.warningBg : mix(t.danger, t.bg, t.dark ? 0.22 : 0.12);
  const ink = a.level === 'info' ? t.accentInk : a.level === 'warning' ? t.text : t.danger;
  return (
    <View
      accessibilityRole={a.level === 'critical' ? 'alert' : 'summary'}
      style={[
        { flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingHorizontal: 16, paddingVertical: 10, backgroundColor: bg },
        edge === 'top'
          ? { paddingTop: insets.top + 10, paddingLeft: 16 + insets.left, paddingRight: 16 + insets.right, borderBottomWidth: 1, borderBottomColor: t.border }
          : { borderTopWidth: 1, borderTopColor: t.border },
      ]}
    >
      <Icon name={a.level === 'info' ? 'info' : 'alert-triangle'} size={16} color={ink} style={{ marginTop: 2 }} />
      <Text style={{ flex: 1, color: t.text, fontSize: 14, lineHeight: 20 }}>{a.text}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Dismiss announcement"
        hitSlop={10}
        onPress={() => {
          setA(null);
          api.dismissAnnouncement(a.id).catch(() => {});
        }}
      >
        <Icon name="x" size={18} color={t.muted} />
      </Pressable>
    </View>
  );
}
