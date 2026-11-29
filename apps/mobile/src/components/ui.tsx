import React from 'react';
import {
  ActivityIndicator,
  Image,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputProps,
  type ViewStyle,
} from 'react-native';
import { useTheme } from '../theme';
import { api, getToken } from '../api';

export function Button({
  title,
  onPress,
  kind = 'primary',
  disabled,
  loading,
  style,
}: {
  title: string;
  onPress: () => void;
  kind?: 'primary' | 'secondary' | 'danger' | 'ghost';
  disabled?: boolean;
  loading?: boolean;
  style?: ViewStyle;
}) {
  const t = useTheme();
  const bg = kind === 'primary' ? t.accent : kind === 'danger' ? t.danger : kind === 'secondary' ? t.surface : 'transparent';
  const fg = kind === 'primary' ? t.accentText : kind === 'danger' ? '#fff' : kind === 'ghost' ? t.accent : t.text;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      disabled={disabled || loading}
      style={({ pressed }) => [
        s.button,
        { backgroundColor: bg, opacity: disabled ? 0.5 : pressed ? 0.8 : 1 },
        kind === 'secondary' && { borderWidth: StyleSheet.hairlineWidth, borderColor: t.border },
        style,
      ]}
    >
      {loading ? <ActivityIndicator color={fg} /> : <Text style={[s.buttonText, { color: fg }]}>{title}</Text>}
    </Pressable>
  );
}

export function Field({ label, hint, ...props }: TextInputProps & { label?: string; hint?: string }) {
  const t = useTheme();
  return (
    <View style={{ marginBottom: 14 }}>
      {label ? <Text style={[s.label, { color: t.muted }]}>{label}</Text> : null}
      <TextInput
        placeholderTextColor={t.muted}
        {...props}
        style={[
          s.input,
          { color: t.text, backgroundColor: t.surface, borderColor: t.border },
          props.multiline && { minHeight: 80, textAlignVertical: 'top' },
          props.style,
        ]}
      />
      {hint ? <Text style={[s.hint, { color: t.muted }]}>{hint}</Text> : null}
    </View>
  );
}

export function Badge({ count, strong }: { count: number; strong?: boolean }) {
  const t = useTheme();
  if (!count) return null;
  return (
    <View style={[s.badge, { backgroundColor: strong ? t.danger : t.muted }]}>
      <Text style={s.badgeText}>{count > 99 ? '99+' : count}</Text>
    </View>
  );
}

const AVATAR_COLORS = ['#6366F1', '#0EA5E9', '#10B981', '#F59E0B', '#EF4444', '#EC4899', '#8B5CF6', '#14B8A6'];
/** `online` draws the presence dot; `dnd` adds a small "z" (notifications paused); `url` shows a photo. */
export function Avatar({ name, size = 36, online, dnd, url }: { name: string; size?: number; online?: boolean; dnd?: boolean; url?: string | null }) {
  const t = useTheme();
  const src = api.avatarSrc(url, getToken());
  const initials = name
    .split(/\s+/)
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return (
    <View style={{ width: size, height: size }}>
      <View
        style={{
          width: size,
          height: size,
          borderRadius: size / 4,
          backgroundColor: AVATAR_COLORS[h % AVATAR_COLORS.length],
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {src ? (
          <Image source={{ uri: src }} style={{ width: size, height: size, borderRadius: size / 4 }} accessibilityIgnoresInvertColors />
        ) : (
          <Text style={{ color: '#fff', fontWeight: '700', fontSize: size * 0.4 }}>{initials || '?'}</Text>
        )}
      </View>
      {online !== undefined ? (
        <View
          style={{
            position: 'absolute',
            right: -2,
            bottom: -2,
            width: 12,
            height: 12,
            borderRadius: 6,
            borderWidth: 2,
            borderColor: t.bg,
            backgroundColor: online ? t.online : t.muted,
          }}
        />
      ) : null}
      {dnd ? (
        <View
          accessibilityLabel="Notifications paused"
          style={{ position: 'absolute', left: -3, bottom: -3, minWidth: 13, height: 13, borderRadius: 7, backgroundColor: t.muted, borderWidth: 1, borderColor: t.bg, alignItems: 'center', justifyContent: 'center' }}
        >
          <Text style={{ color: t.bg, fontSize: 8, fontWeight: '800' }}>z</Text>
        </View>
      ) : null}
    </View>
  );
}

export function Segmented<T extends string | number | null>({
  options,
  value,
  onChange,
}: {
  options: { label: string; value: T }[];
  value: T;
  onChange: (v: T) => void;
}) {
  const t = useTheme();
  return (
    <View style={[s.segment, { backgroundColor: t.surface, borderColor: t.border }]}>
      {options.map((o) => {
        const active = o.value === value;
        return (
          <Pressable
            key={String(o.value)}
            onPress={() => onChange(o.value)}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            style={[s.segmentItem, active && { backgroundColor: t.accent }]}
          >
            <Text style={{ color: active ? t.accentText : t.text, fontSize: 13, fontWeight: active ? '600' : '400' }}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function SectionTitle({ children }: { children: React.ReactNode }) {
  const t = useTheme();
  return <Text style={[s.section, { color: t.muted }]}>{children}</Text>;
}

export function Row({
  title,
  subtitle,
  left,
  right,
  onPress,
  onLongPress,
  bold,
}: {
  title: string;
  subtitle?: string;
  left?: React.ReactNode;
  right?: React.ReactNode;
  onPress?: () => void;
  onLongPress?: () => void;
  bold?: boolean;
}) {
  const t = useTheme();
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      style={({ pressed }) => [s.row, { backgroundColor: pressed ? t.surface : 'transparent' }]}
    >
      {left ? <View style={{ marginRight: 12 }}>{left}</View> : null}
      <View style={{ flex: 1 }}>
        <Text numberOfLines={1} style={{ color: t.text, fontSize: 16, fontWeight: bold ? '700' : '400' }}>
          {title}
        </Text>
        {subtitle ? (
          <Text numberOfLines={2} style={{ color: t.muted, fontSize: 13, marginTop: 2 }}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {right}
    </Pressable>
  );
}

export function Empty({ title, body }: { title: string; body?: string }) {
  const t = useTheme();
  return (
    <View style={{ padding: 32, alignItems: 'center' }}>
      <Text style={{ color: t.text, fontSize: 17, fontWeight: '600', textAlign: 'center' }}>{title}</Text>
      {body ? <Text style={{ color: t.muted, marginTop: 6, textAlign: 'center' }}>{body}</Text> : null}
    </View>
  );
}

export function Loading() {
  const t = useTheme();
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: t.bg }}>
      <ActivityIndicator color={t.accent} />
    </View>
  );
}

export function ErrorText({ children }: { children?: string | null }) {
  const t = useTheme();
  if (!children) return null;
  return <Text style={{ color: t.danger, marginBottom: 12 }}>{children}</Text>;
}

const s = StyleSheet.create({
  button: { height: 46, borderRadius: 10, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 18 },
  buttonText: { fontSize: 16, fontWeight: '600' },
  label: { fontSize: 13, fontWeight: '600', marginBottom: 6 },
  hint: { fontSize: 12, marginTop: 4 },
  input: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 11, fontSize: 16 },
  badge: { minWidth: 20, height: 20, borderRadius: 10, paddingHorizontal: 6, alignItems: 'center', justifyContent: 'center' },
  badgeText: { color: '#fff', fontSize: 12, fontWeight: '700' },
  segment: { flexDirection: 'row', borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, padding: 2, flexWrap: 'wrap' },
  segmentItem: { flexGrow: 1, paddingVertical: 8, paddingHorizontal: 10, borderRadius: 8, alignItems: 'center' },
  section: { fontSize: 12, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.6, marginTop: 18, marginBottom: 6, paddingHorizontal: 16 },
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 11 },
});
