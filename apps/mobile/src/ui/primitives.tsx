import React, { useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Pressable,
  StyleSheet,
  Switch as RNSwitch,
  View,
  type StyleProp,
  type TextInputProps,
  type ViewStyle,
} from 'react-native';
import { CHANNEL_COLORS } from '@huddle/shared';
import { useTheme } from '../theme';
import { api } from '../api';
import { Text, TextInput } from './Text';
import { Icon, type IconName } from './Icon';
import { useFileKey } from '../useFileKey';

// ---------------------------------------------------------------- buttons

export type ButtonKind = 'primary' | 'secondary' | 'danger' | 'ghost';

export function Button({
  title,
  onPress,
  kind = 'primary',
  size = 'md',
  icon,
  disabled,
  loading,
  style,
  accessibilityLabel,
}: {
  title: string;
  onPress: () => void;
  kind?: ButtonKind;
  size?: 'sm' | 'md';
  icon?: IconName;
  disabled?: boolean;
  loading?: boolean;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
}) {
  const t = useTheme();
  const bg = kind === 'primary' ? t.accent : kind === 'danger' ? t.danger : kind === 'secondary' ? t.card : 'transparent';
  const fg = kind === 'primary' ? t.onAccent : kind === 'danger' ? '#FFFFFF' : kind === 'ghost' ? t.accentInk : t.text;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? title}
      accessibilityState={{ disabled: !!(disabled || loading), busy: !!loading }}
      onPress={onPress}
      disabled={disabled || loading}
      style={({ pressed }) => [
        s.button,
        size === 'sm' && s.buttonSm,
        { backgroundColor: bg, opacity: disabled ? 0.45 : 1 },
        kind === 'secondary' && { borderWidth: 1, borderColor: t.borderStrong },
        kind === 'primary' && !disabled && { shadowColor: t.accent, shadowOpacity: t.dark ? 0 : 0.18, shadowRadius: 8, shadowOffset: { width: 0, height: 3 } },
        pressed && { opacity: 0.8 },
        pressed && kind === 'ghost' && { backgroundColor: t.surface },
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={fg} />
      ) : (
        <View style={s.buttonInner}>
          {icon ? <Icon name={icon} size={size === 'sm' ? 16 : 18} color={fg} /> : null}
          <Text style={[s.buttonText, size === 'sm' && { fontSize: 14 }, { color: fg }]} numberOfLines={1}>
            {title}
          </Text>
        </View>
      )}
    </Pressable>
  );
}

/** 44pt icon-only button (round). `tone="frame"` is kept for older call sites: headers are light now. */
export function IconButton({
  icon,
  onPress,
  onLongPress,
  accessibilityLabel,
  tone = 'default',
  filled,
  size = 20,
  color,
  disabled,
  badge,
  style,
  selected,
}: {
  icon: IconName;
  onPress?: () => void;
  onLongPress?: () => void;
  accessibilityLabel: string;
  tone?: 'default' | 'frame' | 'accent';
  filled?: boolean;
  size?: number;
  color?: string;
  disabled?: boolean;
  badge?: number;
  style?: StyleProp<ViewStyle>;
  selected?: boolean;
}) {
  const t = useTheme();
  const fg = color ?? (tone === 'frame' ? t.text : tone === 'accent' ? t.accentInk : t.muted);
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: !!disabled, selected }}
      hitSlop={4}
      style={({ pressed }) => [
        s.iconBtn,
        filled && { backgroundColor: t.chip },
        selected && { backgroundColor: t.accentSoft },
        pressed && { backgroundColor: t.chip },
        disabled && { opacity: 0.4 },
        style,
      ]}
    >
      <Icon name={icon} size={size} color={selected ? t.accentText : fg} />
      {badge ? (
        <View style={s.iconBadge}>
          <Badge count={badge} small />
        </View>
      ) : null}
    </Pressable>
  );
}

// ---------------------------------------------------------------- badges, chips

/** "Needs you" count pill (the look's hot colour). `strong={false}` for a quieter grey count. */
export function Badge({ count, strong = true, small }: { count: number; strong?: boolean; small?: boolean }) {
  const t = useTheme();
  if (!count) return null;
  return (
    <View
      style={[s.badge, small && s.badgeSm, { backgroundColor: strong ? t.badge : t.chip }]}
      accessibilityLabel={`${count} ${count === 1 ? 'mention' : 'mentions'}`}
    >
      <Text style={[s.badgeText, small && { fontSize: 11 }, !strong && { color: t.muted }]}>{count > 99 ? '99+' : count}</Text>
    </View>
  );
}

/** Small unread dot. */
export function Dot({ color }: { color?: string }) {
  const t = useTheme();
  return <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: color ?? t.text }} />;
}

/** Role chip: "Guest", "App", "Admin"… (outlined pill). */
export function Tag({ label, tone = 'muted' }: { label: string; tone?: 'muted' | 'accent' | 'danger' }) {
  const t = useTheme();
  const c = tone === 'accent' ? t.accentInk : tone === 'danger' ? t.danger : t.muted;
  return (
    <View style={[s.tag, { borderColor: tone === 'muted' ? t.line : c }]}>
      <Text style={{ fontSize: 11, fontWeight: '700', color: c }}>{label}</Text>
    </View>
  );
}

/**
 * Filled status pill, as on Today rows and message headers: "Action · due Fri" (hot),
 * "Needs reply" (accent), "FYI" / "@you" (neutral).
 */
export function Pill({ label, tone = 'muted', icon, strike }: { label: string; tone?: 'hot' | 'accent' | 'muted'; icon?: IconName; strike?: boolean }) {
  const t = useTheme();
  const bg = tone === 'hot' ? t.hotSoft : tone === 'accent' ? t.accentSoft : t.chip;
  const fg = tone === 'hot' ? t.hotText : tone === 'accent' ? t.accentText : t.muted;
  return (
    <View style={[s.pill, { backgroundColor: bg }]}>
      {icon ? <Icon name={icon} size={10} color={fg} /> : null}
      <Text numberOfLines={1} style={{ fontSize: 11, fontWeight: '800', color: fg, textDecorationLine: strike ? 'line-through' : 'none' }}>
        {label}
      </Text>
    </View>
  );
}

/** Outlined pill button for light headers ("Huddle", "Canvas", details). Icon-only when no label. */
export function PillButton({
  label,
  icon,
  onPress,
  accessibilityLabel,
  active,
  tone,
}: {
  label?: string;
  icon?: IconName;
  onPress: () => void;
  accessibilityLabel?: string;
  active?: boolean;
  tone?: 'success';
}) {
  const t = useTheme();
  const fg = tone === 'success' ? '#FFFFFF' : active ? t.accentText : t.text;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={active !== undefined ? { selected: active } : undefined}
      hitSlop={4}
      style={({ pressed }) => [
        s.pillBtn,
        !label && { width: 34, paddingHorizontal: 0 },
        { borderColor: tone === 'success' ? t.successFill : active ? t.accent : t.line, backgroundColor: tone === 'success' ? t.successFill : active ? t.accentSoft : pressed ? t.chip : 'transparent' },
      ]}
    >
      {icon ? <Icon name={icon} size={15} color={fg} /> : null}
      {label ? (
        <Text style={{ fontSize: 13, fontWeight: '700', color: fg }} numberOfLines={1}>
          {label}
        </Text>
      ) : null}
    </Pressable>
  );
}

/** Rounded colour tile with an emoji or icon (channel icons, Today rows, settings icons). */
export function Tile({ size = 36, color, emoji, icon, iconColor, radius }: { size?: number; color?: string; emoji?: string | null; icon?: IconName; iconColor?: string; radius?: number }) {
  const t = useTheme();
  return (
    <View
      style={{ width: size, height: size, borderRadius: radius ?? Math.round(size * 0.29), backgroundColor: color ?? t.chip, alignItems: 'center', justifyContent: 'center' }}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {emoji ? (
        <Text style={{ fontSize: Math.round(size * 0.46), lineHeight: Math.round(size * 0.66) }}>{emoji}</Text>
      ) : icon ? (
        <Icon name={icon} size={Math.round(size * 0.5)} color={iconColor ?? (color ? '#FFFFFF' : t.muted)} />
      ) : null}
    </View>
  );
}

export function Chip({
  label,
  selected,
  onPress,
  icon,
  onRemove,
  accessibilityLabel,
}: {
  label: string;
  selected?: boolean;
  onPress?: () => void;
  icon?: IconName;
  onRemove?: () => void;
  accessibilityLabel?: string;
}) {
  const t = useTheme();
  const fg = selected ? t.bg : t.text;
  return (
    <Pressable
      onPress={onRemove ?? onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ selected: !!selected }}
      style={({ pressed }) => [
        s.chip,
        {
          backgroundColor: selected ? t.text : 'transparent',
          borderColor: selected ? t.text : t.line,
          opacity: pressed ? 0.75 : 1,
        },
      ]}
    >
      {icon ? <Icon name={icon} size={14} color={fg} /> : null}
      <Text style={{ color: fg, fontSize: 13, fontWeight: selected ? '700' : '600' }} numberOfLines={1}>
        {label}
      </Text>
      {onRemove ? <Icon name="x" size={14} color={fg} /> : null}
    </Pressable>
  );
}

// ---------------------------------------------------------------- avatars

export function avatarColor(seed: string) {
  let h = 0;
  for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return CHANNEL_COLORS[h % CHANNEL_COLORS.length];
}

export function initialsOf(name: string) {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .map((p) => p[0])
      .join('')
      .slice(0, 2)
      .toUpperCase() || '?'
  );
}

/**
 * Round avatar (v2). `online` draws presence: a green dot when
 * active, a hollow ring when away. `dnd` swaps the dot for a small moon (notifications paused).
 * `ring` is the colour behind the avatar (e.g. the header frame) so the dot's border blends in.
 */
export function Avatar({
  name,
  size = 36,
  online,
  dnd,
  url,
  ring,
}: {
  name: string;
  size?: number;
  online?: boolean;
  dnd?: boolean;
  url?: string | null;
  ring?: string;
}) {
  const t = useTheme();
  useFileKey(); // scale: signed avatar URLs
  const src = api.avatarSrc(url);
  const radius = size / 2;
  const dot = size >= 40 ? 12 : size >= 28 ? 10 : 8;
  const ringColor = ring ?? t.bg;
  return (
    <View style={{ width: size, height: size }}>
      <View style={{ width: size, height: size, borderRadius: radius, backgroundColor: avatarColor(name), alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
        {src ? (
          <Image source={{ uri: src }} style={{ width: size, height: size }} accessibilityIgnoresInvertColors />
        ) : (
          <Text style={{ color: '#FFFFFF', fontWeight: '800', fontSize: Math.round(size * 0.36), letterSpacing: 0.2 }}>{initialsOf(name)}</Text>
        )}
      </View>
      {dnd ? (
        <View
          accessibilityLabel="Notifications paused"
          style={[s.presence, { width: dot + 2, height: dot + 2, borderRadius: (dot + 2) / 2, backgroundColor: ringColor, alignItems: 'center', justifyContent: 'center' }]}
        >
          <Icon name="moon" size={dot - 2} color={t.muted} />
        </View>
      ) : online !== undefined ? (
        <View
          style={[
            s.presence,
            { width: dot, height: dot, borderRadius: dot / 2, borderWidth: 2 },
            online ? { backgroundColor: t.online, borderColor: ringColor } : { backgroundColor: ringColor, borderColor: t.away },
          ]}
        />
      ) : null}
    </View>
  );
}

// ---------------------------------------------------------------- list rows & headers

/**
 * Standard list row: optional leading icon/element, title + subtitle, trailing value/element
 * and an optional chevron. Height follows the density preference.
 */
export function ListRow({
  title,
  subtitle,
  left,
  icon,
  iconColor,
  right,
  value,
  chevron,
  onPress,
  onLongPress,
  bold,
  destructive,
  numberOfLines = 2,
  accessibilityLabel,
  style,
}: {
  title: string;
  subtitle?: string | null;
  left?: React.ReactNode;
  icon?: IconName;
  iconColor?: string;
  right?: React.ReactNode;
  value?: string;
  chevron?: boolean;
  onPress?: () => void;
  onLongPress?: () => void;
  bold?: boolean;
  destructive?: boolean;
  numberOfLines?: number;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const t = useTheme();
  const fg = destructive ? t.danger : t.text;
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      disabled={!onPress && !onLongPress}
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityLabel={accessibilityLabel}
      style={({ pressed }) => [s.row, { minHeight: t.rowHeight + (subtitle ? 14 : 6) }, pressed && { backgroundColor: t.surface }, style]}
    >
      {icon ? (
        <View style={[s.rowIcon, { backgroundColor: destructive ? t.hotSoft : t.chip }]}>
          <Icon name={icon} size={17} color={destructive ? t.danger : iconColor ?? t.text} />
        </View>
      ) : left ? (
        <View style={{ marginRight: 12 }}>{left}</View>
      ) : null}
      <View style={{ flex: 1, paddingVertical: 8 }}>
        <Text numberOfLines={1} style={{ color: fg, fontSize: 16, fontWeight: bold ? '800' : '500' }}>
          {title}
        </Text>
        {subtitle ? (
          <Text numberOfLines={numberOfLines} style={{ color: t.muted, fontSize: 13, lineHeight: 18, marginTop: 1 }}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {value ? <Text style={{ color: t.muted, fontSize: 15, marginLeft: 8 }}>{value}</Text> : null}
      {right ? <View style={{ marginLeft: 8 }}>{right}</View> : null}
      {chevron ? <Icon name="chevron-right" size={18} color={t.faint} style={{ marginLeft: 6 }} /> : null}
    </Pressable>
  );
}

/** Section label: small caps-style uppercase, secondary colour (v2 "SPACES", "PEOPLE"). */
export function SectionHeader({
  children,
  collapsed,
  onPress,
  onLongPress,
  right,
  style,
}: {
  children: React.ReactNode;
  collapsed?: boolean;
  onPress?: () => void;
  onLongPress?: () => void;
  right?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const t = useTheme();
  const collapsible = collapsed !== undefined;
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      disabled={!onPress && !onLongPress}
      accessibilityRole={onPress ? 'button' : 'header'}
      accessibilityState={collapsible ? { expanded: !collapsed } : undefined}
      style={[s.section, style]}
    >
      {collapsible ? <Icon name={collapsed ? 'chevron-right' : 'chevron-down'} size={14} color={t.muted} /> : null}
      <Text style={{ color: t.muted, fontSize: 12, fontWeight: '800', letterSpacing: 0.9, textTransform: 'uppercase', flex: 1 }}>{children}</Text>
      {right}
    </Pressable>
  );
}

export function Divider({ inset = 0 }: { inset?: number }) {
  const t = useTheme();
  return <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: t.border, marginLeft: inset }} />;
}

/** Grouped block (settings, forms): soft rounded card on the surface colour. */
export function Card({ children, style }: { children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  const t = useTheme();
  return <View style={[s.card, { borderColor: t.border, backgroundColor: t.card }, style]}>{children}</View>;
}

/**
 * Inset grouped list (v2 settings): an optional section label, then the rows on a rounded
 * card with hairlines between them. Put it on a `t.canvas` background.
 */
export function ListGroup({ title, children, style }: { title?: string; children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  const t = useTheme();
  const rows = React.Children.toArray(children).filter(Boolean);
  if (!rows.length) return null;
  return (
    <View style={style}>
      {title ? <SectionHeader style={{ paddingHorizontal: 28 }}>{title}</SectionHeader> : <View style={{ height: 14 }} />}
      <View style={[s.group, { borderColor: t.line, backgroundColor: t.card }]}>
        {rows.map((r, i) => (
          <React.Fragment key={i}>
            {i ? <Divider inset={60} /> : null}
            {r}
          </React.Fragment>
        ))}
      </View>
    </View>
  );
}

// ---------------------------------------------------------------- inputs

export function TextField({
  label,
  hint,
  error,
  style,
  containerStyle,
  ...props
}: TextInputProps & { label?: string; hint?: string; error?: string | null; containerStyle?: StyleProp<ViewStyle> }) {
  const t = useTheme();
  const [focus, setFocus] = useState(false);
  return (
    <View style={[{ marginBottom: 14 }, containerStyle]}>
      {label ? <Text style={[s.label, { color: t.text }]}>{label}</Text> : null}
      <TextInput
        accessibilityLabel={props.accessibilityLabel ?? label}
        {...props}
        onFocus={(e) => {
          setFocus(true);
          props.onFocus?.(e);
        }}
        onBlur={(e) => {
          setFocus(false);
          props.onBlur?.(e);
        }}
        style={[
          s.input,
          { backgroundColor: t.field, borderColor: error ? t.danger : focus ? t.accent : t.borderStrong },
          focus && { borderWidth: 2, paddingHorizontal: 11 },
          props.multiline && { minHeight: 88, textAlignVertical: 'top', paddingTop: 11 },
          style,
        ]}
      />
      {error ? <Text style={{ color: t.danger, fontSize: 13, marginTop: 4 }}>{error}</Text> : hint ? <Text style={[s.hint, { color: t.muted }]}>{hint}</Text> : null}
    </View>
  );
}

/** Search box with a leading magnifier. */
export function SearchField(props: TextInputProps & { style?: StyleProp<ViewStyle> }) {
  const t = useTheme();
  const { style, ...rest } = props;
  return (
    <View style={[s.search, { backgroundColor: t.chip, borderColor: t.line }, style]}>
      <Icon name="search" size={16} color={t.muted} />
      <TextInput
        autoCorrect={false}
        autoCapitalize="none"
        returnKeyType="search"
        {...rest}
        style={{ flex: 1, fontSize: 16, paddingVertical: 8, marginLeft: 8 }}
      />
    </View>
  );
}

export function Switch({ value, onValueChange, accessibilityLabel, disabled }: { value: boolean; onValueChange: (v: boolean) => void; accessibilityLabel?: string; disabled?: boolean }) {
  const t = useTheme();
  return (
    <RNSwitch
      value={value}
      onValueChange={onValueChange}
      disabled={disabled}
      accessibilityLabel={accessibilityLabel}
      trackColor={{ true: t.accent, false: t.borderStrong }}
      thumbColor="#FFFFFF"
      ios_backgroundColor={t.borderStrong}
      {...({ activeThumbColor: '#FFFFFF' } as object)}
    />
  );
}

/** A list row with a trailing switch; tapping the row toggles it. */
export function SwitchRow({
  title,
  subtitle,
  value,
  onValueChange,
  icon,
  disabled,
}: {
  title: string;
  subtitle?: string;
  value: boolean;
  onValueChange: (v: boolean) => void;
  icon?: IconName;
  disabled?: boolean;
}) {
  return (
    <ListRow
      title={title}
      subtitle={subtitle}
      icon={icon}
      onPress={disabled ? undefined : () => onValueChange(!value)}
      accessibilityLabel={title}
      right={<Switch value={value} onValueChange={onValueChange} accessibilityLabel={title} disabled={disabled} />}
    />
  );
}

export function SegmentedControl<T extends string | number | null>({
  options,
  value,
  onChange,
  style,
}: {
  options: { label: string; value: T; icon?: IconName }[];
  value: T;
  onChange: (v: T) => void;
  style?: StyleProp<ViewStyle>;
}) {
  const t = useTheme();
  return (
    <View style={[s.segment, { backgroundColor: t.chip }, style]} accessibilityRole="tablist">
      {options.map((o) => {
        const active = o.value === value;
        return (
          <Pressable
            key={String(o.value)}
            onPress={() => onChange(o.value)}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            style={[s.segmentItem, active && [s.segmentActive, { backgroundColor: t.dark ? t.navActive : t.card }]]}
          >
            {o.icon ? <Icon name={o.icon} size={14} color={active ? t.text : t.muted} /> : null}
            <Text style={{ color: active ? t.text : t.muted, fontSize: 14, fontWeight: active ? '800' : '600' }} numberOfLines={1}>
              {o.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

// ---------------------------------------------------------------- states

export function EmptyState({
  title,
  body,
  icon,
  action,
}: {
  title: string;
  body?: string;
  icon?: IconName;
  action?: { label: string; onPress: () => void };
}) {
  const t = useTheme();
  return (
    <View style={{ paddingHorizontal: 32, paddingVertical: 40, alignItems: 'center' }}>
      {icon ? (
        <View style={[s.emptyIcon, { backgroundColor: t.accentSoft }]}>
          <Icon name={icon} size={26} color={t.accentText} />
        </View>
      ) : null}
      <Text style={{ color: t.text, fontSize: 18, fontWeight: '800', textAlign: 'center', letterSpacing: -0.2 }}>{title}</Text>
      {body ? <Text style={{ color: t.muted, fontSize: 15, lineHeight: 21, marginTop: 6, textAlign: 'center' }}>{body}</Text> : null}
      {action ? <Button title={action.label} onPress={action.onPress} size="sm" style={{ marginTop: 16, paddingHorizontal: 16 }} /> : null}
    </View>
  );
}

export function Loading() {
  const t = useTheme();
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: t.bg, padding: 24 }}>
      <ActivityIndicator color={t.accentInk} />
    </View>
  );
}

export function ErrorText({ children }: { children?: string | null }) {
  const t = useTheme();
  if (!children) return null;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 6, marginBottom: 12 }} accessibilityLiveRegion="polite">
      <Icon name="alert-circle" size={16} color={t.danger} style={{ marginTop: 2 }} />
      <Text style={{ color: t.danger, fontSize: 14, flex: 1, lineHeight: 20 }}>{children}</Text>
    </View>
  );
}

/** Light informational banner (tips, warnings). */
export function Notice({ children, icon = 'info', tone = 'info', onPress }: { children: React.ReactNode; icon?: IconName; tone?: 'info' | 'warning'; onPress?: () => void }) {
  const t = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      style={[s.notice, { backgroundColor: tone === 'warning' ? t.warningBg : t.accentSoft }]}
      accessibilityRole={onPress ? 'button' : undefined}
    >
      <Icon name={icon} size={16} color={tone === 'warning' ? t.text : t.accentText} style={{ marginTop: 2 }} />
      <Text style={{ color: t.text, fontSize: 14, lineHeight: 20, flex: 1 }}>{children}</Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  button: { minHeight: 46, borderRadius: 999, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 20 },
  buttonSm: { minHeight: 36, paddingHorizontal: 14 },
  buttonInner: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  buttonText: { fontSize: 16, fontWeight: '700' },
  iconBtn: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  iconBadge: { position: 'absolute', top: 2, right: 0 },
  badge: { minWidth: 22, height: 20, borderRadius: 10, paddingHorizontal: 7, alignItems: 'center', justifyContent: 'center' },
  badgeSm: { minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 5 },
  badgeText: { color: '#FFFFFF', fontSize: 12, fontWeight: '800' },
  tag: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 7, paddingVertical: 0 },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 1, flexShrink: 1 },
  pillBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, height: 34, borderRadius: 17, borderWidth: 1, paddingHorizontal: 12 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 32, borderRadius: 16, borderWidth: 1, paddingHorizontal: 13 },
  presence: { position: 'absolute', right: -2, bottom: -2 },
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16 },
  rowIcon: { width: 32, height: 32, borderRadius: 10, alignItems: 'center', justifyContent: 'center', marginRight: 12 },
  section: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 16, paddingTop: 20, paddingBottom: 6, minHeight: 40 },
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 16, overflow: 'hidden' },
  group: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 16, overflow: 'hidden', marginHorizontal: 16 },
  label: { fontSize: 14, fontWeight: '700', marginBottom: 6 },
  hint: { fontSize: 13, marginTop: 5, lineHeight: 18 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, minHeight: 46, paddingVertical: 10, fontSize: 16 },
  search: { flexDirection: 'row', alignItems: 'center', borderRadius: 12, paddingHorizontal: 12, minHeight: 42 },
  segment: { flexDirection: 'row', flexWrap: 'wrap', borderRadius: 999, padding: 3 },
  segmentItem: { flexGrow: 1, flexDirection: 'row', gap: 6, minHeight: 34, paddingHorizontal: 12, borderRadius: 999, alignItems: 'center', justifyContent: 'center' },
  segmentActive: { shadowColor: '#000', shadowOpacity: 0.08, shadowRadius: 3, shadowOffset: { width: 0, height: 1 }, elevation: 1 },
  emptyIcon: { width: 60, height: 60, borderRadius: 30, alignItems: 'center', justifyContent: 'center', marginBottom: 14 },
  notice: { flexDirection: 'row', gap: 8, borderRadius: 14, padding: 12, marginHorizontal: 16, marginVertical: 8 },
});
