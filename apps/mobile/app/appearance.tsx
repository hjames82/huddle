import React from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { THEMES, type ThemeName } from '@huddle/shared';
import { useTheme, useUiPrefs } from '../src/theme';
import { useStore } from '../src/store';
import { Avatar, Icon, SectionHeader, SegmentedControl, Text } from '../src/components/ui';
import { AutoplayGifsRow } from '../src/components/GiphyBits';

/** Theme, light/dark mode and density. Saved on your account, so the web app matches. */
export default function Appearance() {
  const t = useTheme();
  const { prefs, setPrefs } = useUiPrefs();
  const { state } = useStore();
  const name = state.user?.displayName ?? 'You';
  return (
    <ScrollView style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={{ paddingBottom: 40 }}>
      <SectionHeader>Theme</SectionHeader>
      <View style={s.grid} accessibilityRole="radiogroup">
        {(Object.keys(THEMES) as ThemeName[]).map((k) => {
          const th = THEMES[k];
          const on = prefs.theme === k;
          return (
            <Pressable
              key={k}
              onPress={() => setPrefs({ theme: k })}
              accessibilityRole="radio"
              accessibilityState={{ checked: on }}
              accessibilityLabel={`${th.label} theme`}
              style={[s.swatch, { borderColor: on ? t.accent : t.border, borderWidth: on ? 2 : 1, backgroundColor: t.card }]}
            >
              <View style={[s.preview, { backgroundColor: t.dark ? '#1A1D21' : '#FFFFFF', borderColor: t.border }]}>
                <View style={{ height: 22, backgroundColor: th.frame, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 6, gap: 4 }}>
                  <View style={{ width: 10, height: 10, borderRadius: 3, backgroundColor: '#FFFFFF' }} />
                  <View style={{ width: 34, height: 5, borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.7)' }} />
                </View>
                <View style={{ padding: 6, gap: 4, flex: 1 }}>
                  <View style={{ width: '70%', height: 5, borderRadius: 3, backgroundColor: t.borderStrong }} />
                  <View style={{ width: '50%', height: 5, borderRadius: 3, backgroundColor: t.borderStrong }} />
                  <View style={{ flex: 1 }} />
                  <View style={{ alignSelf: 'flex-end', width: 18, height: 12, borderRadius: 3, backgroundColor: th.accent }} />
                </View>
              </View>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 8 }}>
                <Text style={{ fontSize: 15, fontWeight: on ? '900' : '700', flex: 1 }}>{th.label}</Text>
                {on ? <Icon name="check-circle" size={18} color={t.accentInk} /> : null}
              </View>
            </Pressable>
          );
        })}
      </View>

      <SectionHeader>Mode</SectionHeader>
      <View style={{ paddingHorizontal: 16 }}>
        <SegmentedControl
          value={prefs.colorMode}
          onChange={(colorMode) => setPrefs({ colorMode })}
          options={[
            { label: 'System', value: 'system', icon: 'smartphone' },
            { label: 'Light', value: 'light', icon: 'sun' },
            { label: 'Dark', value: 'dark', icon: 'moon' },
          ]}
        />
      </View>

      <SectionHeader>Density</SectionHeader>
      <View style={{ paddingHorizontal: 16 }}>
        <SegmentedControl
          value={prefs.density}
          onChange={(density) => setPrefs({ density })}
          options={[
            { label: 'Comfortable', value: 'comfortable' },
            { label: 'Compact', value: 'compact' },
          ]}
        />
      </View>

      <SectionHeader>Preview</SectionHeader>
      <View style={[s.sample, { borderColor: t.border }]}>
        <View style={{ flexDirection: 'row', gap: 10, paddingVertical: t.msgPad }}>
          <Avatar name={name} url={state.user?.avatarUrl} size={t.avatarSize} />
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 16, fontWeight: '900' }}>
              {name} <Text style={{ fontSize: 12, color: t.muted, fontWeight: '400' }}>9:41 AM</Text>
            </Text>
            <Text style={{ fontSize: 16, lineHeight: 23 }}>
              Looks good in <Text style={{ fontWeight: '900' }}>{THEMES[prefs.theme].label}</Text>.{' '}
              <Text style={{ color: t.link }}>Release notes</Text>
            </Text>
          </View>
        </View>
      </View>
      <SectionHeader>GIFs</SectionHeader>
      <AutoplayGifsRow />
      <Text style={{ color: t.muted, fontSize: 13, paddingHorizontal: 16, marginTop: 12, lineHeight: 18 }}>
        Your appearance is saved to your account and applies on the web too.
      </Text>
    </ScrollView>
  );
}

const s = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, paddingHorizontal: 16 },
  swatch: { width: '47%', flexGrow: 1, borderRadius: 12, padding: 10 },
  preview: { height: 78, borderRadius: 8, overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth },
  sample: { marginHorizontal: 16, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 4 },
});
