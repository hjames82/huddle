import React from 'react';
import { Alert, Pressable, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { errorMessage } from '../api';
import { useStore } from '../store';
import { useTheme } from '../theme';
import { Text } from '../ui/Text';
import { Icon } from '../ui/Icon';
import { Sheet } from '../ui/Sheet';

export function workspaceInitials(name: string) {
  return name.replace(/[^\p{L}\p{N}]/gu, '').slice(0, 2).toUpperCase() || '?';
}

/** White rounded square with the workspace's initials, as in the Home header. */
export function WorkspaceIcon({ name, size = 36, inverted }: { name: string; size?: number; inverted?: boolean }) {
  const t = useTheme();
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size / 4),
        backgroundColor: inverted ? t.frame : '#FFFFFF',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Text style={{ color: inverted ? '#FFFFFF' : t.frame, fontWeight: '900', fontSize: Math.round(size * 0.42) }}>{workspaceInitials(name)}</Text>
    </View>
  );
}

/** Bottom sheet listing your workspaces (tap to switch) plus "Add a workspace". */
export function WorkspaceSwitcher({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const t = useTheme();
  const { state, actions } = useStore();
  async function pick(id: string) {
    onClose();
    if (id === state.workspace?.id) return;
    try {
      await actions.selectWorkspace(id);
    } catch (e) {
      // e.g. the workspace's security policy needs something first — the picker explains.
      Alert.alert('Could not switch', errorMessage(e));
      router.push('/workspaces');
    }
  }
  return (
    <Sheet visible={visible} onClose={onClose} title="Workspaces">
      {state.workspaces.map((w) => {
        const current = w.id === state.workspace?.id;
        return (
          <Pressable
            key={w.id}
            onPress={() => pick(w.id)}
            accessibilityRole="button"
            accessibilityState={{ selected: current }}
            style={({ pressed }) => [s.row, pressed && { backgroundColor: t.surface }]}
          >
            <View style={[s.ring, { borderColor: current ? t.accent : 'transparent' }]}>
              <WorkspaceIcon name={w.name} size={36} inverted />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 16, fontWeight: '900' }} numberOfLines={1}>
                {w.name}
              </Text>
              <Text style={{ fontSize: 13, color: t.muted }}>{w.role === 'owner' ? 'Owner' : w.role === 'admin' ? 'Admin' : w.role === 'guest' ? 'Guest' : 'Member'}</Text>
            </View>
            {current ? <Icon name="check" size={20} color={t.accentInk} /> : null}
          </Pressable>
        );
      })}
      <Pressable
        onPress={() => {
          onClose();
          router.push('/workspaces');
        }}
        accessibilityRole="button"
        style={({ pressed }) => [s.row, pressed && { backgroundColor: t.surface }]}
      >
        <View style={[s.add, { backgroundColor: t.chip }]}>
          <Icon name="plus" size={20} color={t.text} />
        </View>
        <Text style={{ fontSize: 16, flex: 1 }}>Add a workspace</Text>
      </Pressable>
    </Sheet>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 60, paddingHorizontal: 16 },
  ring: { borderWidth: 2, borderRadius: 12, padding: 2 },
  add: { width: 44, height: 44, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
});
