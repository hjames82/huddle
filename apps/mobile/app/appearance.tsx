import React from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { paletteFor, THEMES, type ThemeName } from '@huddle/shared';
import { useTheme, useUiPrefs } from '../src/theme';
import { useStore } from '../src/store';
import { Avatar, Icon, SectionHeader, SegmentedControl, Text } from '../src/components/ui';
import { AutoplayGifsRow } from '../src/components/GiphyBits';
import { readable } from '../src/layout/adaptive';

/** Theme, light/dark mode and density. Saved on your account, so the web app matches. */
export default function Appearance() {
  const t = useTheme();
  const { prefs, setPrefs } = useUiPrefs();
  const { state } = useStore();
  const name = state.user?.displayName ?? 'You';
  return (
    <ScrollView style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={[{ paddingBottom: 40 }, readable()]}>
      <SectionHeader>Look</SectionHeader>
      <View style={s.grid} accessibilityRole="radiogroup">
        {(Object.keys(THEMES) as ThemeName[]).map((k) => {
          const th = THEMES[k];
          const p = paletteFor(k, t.dark);
          const on = prefs.theme === k;
          return (
            <Pressable
              key={k}
              onPress={() => setPrefs({ theme: k })}
              accessibilityRole="radio"
              accessibilityState={{ checked: on }}
              accessibilityLabel={`${th.label} look`}
              style={[s.swatch, { borderColor: on ? t.accent : t.line, borderWidth: on ? 2 : 1, backgroundColor: t.card }]}
            >
              {/* Mini Today: navigation strip, a row with a "needs you" tag, and the accent Send. */}
              <View style={[s.preview, { backgroundColor: p.surface, borderColor: p.line }]}>
                <View style={{ height: 18, backgroundColor: p.nav, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 6, gap: 4 }}>
                  <View style={{ width: 9, height: 9, borderRadius: 3, backgroundColor: p.accent }} />
                  <View style={{ width: 30, height: 4, borderRadius: 2, backgroundColor: p.navText, opacity: 0.5 }} />
                </View>
                <View style={{ padding: 6, gap: 5, flex: 1 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                    <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: '#7C3AED' }} />
                    <View style={{ width: 26, height: 4, borderRadius: 2, backgroundColor: p.text, opacity: 0.7 }} />
                    <View style={{ width: 18, height: 7, borderRadius: 4, backgroundColor: p.hotSoft }} />
                  </View>
                  <View style={{ width: '70%', height: 4, borderRadius: 2, backgroundColor: p.muted, opacity: 0.5 }} />
                  <View style={{ flex: 1 }} />
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, height: 14, borderRadius: 7, borderWidth: 1, borderColor: p.line, backgroundColor: p.field, paddingLeft: 6, paddingRight: 1 }}>
                    <View style={{ flex: 1, height: 3, borderRadius: 2, backgroundColor: p.muted, opacity: 0.35 }} />
                    <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: p.accent }} />
                  </View>
                </View>
              </View>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 8 }}>
                <Text style={{ fontSize: 15, fontWeight: on ? '800' : '600', flex: 1 }}>{th.label}</Text>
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
      <View style={[s.sample, { borderColor: t.line, backgroundColor: t.card }]}>
        <View style={{ flexDirection: 'row', gap: 10, paddingVertical: t.msgPad }}>
          <Avatar name={name} url={state.user?.avatarUrl} size={t.avatarSize} />
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 15, fontWeight: '800' }}>
              {name} <Text style={{ fontSize: 12, color: t.muted, fontWeight: '400' }}>9:41 AM</Text>
            </Text>
            <Text style={{ fontSize: 15, lineHeight: 22 }}>
              Looks good in <Text style={{ fontWeight: '800' }}>{THEMES[prefs.theme].label}</Text>.{' '}
              <Text style={{ color: t.link, fontWeight: '700' }}>Release notes</Text>
            </Text>
            <View style={{ flexDirection: 'row', gap: 6, marginTop: 6 }}>
              <View style={[s.react, { borderColor: t.accent, backgroundColor: t.accentSoft }]}>
                <Text style={{ fontSize: 12, fontWeight: '700', color: t.accentText }}>🎉 4</Text>
              </View>
              <View style={[s.react, { borderColor: t.line }]}>
                <Text style={{ fontSize: 12, fontWeight: '700' }}>👀 2</Text>
              </View>
            </View>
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
  swatch: { width: '47%', flexGrow: 1, borderRadius: 16, padding: 10 },
  preview: { height: 82, borderRadius: 10, overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth },
  sample: { marginHorizontal: 16, borderWidth: 1, borderRadius: 16, paddingHorizontal: 12, paddingVertical: 6 },
  react: { height: 24, paddingHorizontal: 8, borderRadius: 12, borderWidth: 1, justifyContent: 'center' },
});
