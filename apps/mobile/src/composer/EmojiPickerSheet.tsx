import React, { useMemo, useRef, useState } from 'react';
import { FlatList, Modal, Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import { Text, TextInput } from '../ui/Text';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { READABLE_WIDTH, EMOJI_CATEGORIES, emojiInCategory, emojiName, emojiTokenName, searchEmoji } from '@huddle/shared';
import { useTheme } from '../theme';
import { useStore } from '../store';
import { noteEmojiUsed, useCustomEmoji, useRecentEmoji } from './customEmoji';
import { EmojiGlyph } from './EmojiGlyph';
import { Icon, type IconName } from '../ui/Icon';
import { IconButton, SearchField } from '../ui/primitives';
import { ALL_ORIENTATIONS } from '../layout/adaptive';

const CAT_ICONS: Record<string, IconName> = {
  results: 'search',
  recent: 'clock',
  custom: 'star',
  smileys: 'smile',
  people: 'users',
  nature: 'feather',
  food: 'coffee',
  travel: 'map-pin',
  activities: 'award',
  objects: 'box',
  symbols: 'heart',
  flags: 'flag',
};

interface Item {
  value: string;
  name: string;
}
type Row = { kind: 'head'; key: string; label: string } | { kind: 'row'; key: string; items: Item[] };

/**
 * Full emoji picker as a bottom sheet: search, category jump bar, recently used, and the
 * workspace's custom emoji. `onPick` gets a character, or `:name:` for custom emoji.
 */
export function EmojiPickerSheet({ visible, onClose, onPick, title = 'Emoji' }: { visible: boolean; onClose: () => void; onPick: (v: string) => void; title?: string }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const { state } = useStore();
  const custom = useCustomEmoji(state.workspace?.id);
  const recent = useRecentEmoji();
  const [query, setQuery] = useState('');
  const list = useRef<FlatList<Row>>(null);
  // A centred sheet of readable width on wide windows; the grid fits the sheet, not the window.
  const sheetW = Math.min(width - insets.left - insets.right, READABLE_WIDTH);
  const cols = Math.max(6, Math.min(10, Math.floor((sheetW - 16) / 46)));
  const cell = (sheetW - 16) / cols;

  const { rows, heads } = useMemo(() => {
    const sections: { id: string; label: string; icon: string; items: Item[] }[] = [];
    const q = query.trim().toLowerCase().replace(/^:|:$/g, '');
    if (q) {
      const hits = [
        ...custom.list.filter((c) => c.name.includes(q)).map((c) => ({ value: `:${c.name}:`, name: c.name })),
        ...searchEmoji(q, 120).map((e) => ({ value: e.emoji, name: e.names[0] })),
      ];
      sections.push({ id: 'results', label: hits.length ? 'Search results' : `No emoji match “${query}”`, icon: '🔍', items: hits });
    } else {
      const rec = recent
        .map((v) => {
          const n = emojiTokenName(v);
          if (n) return custom.byName.has(n) ? { value: v, name: n } : null;
          return { value: v, name: emojiName(v) ?? v };
        })
        .filter((x): x is Item => !!x);
      if (rec.length) sections.push({ id: 'recent', label: 'Recently used', icon: '🕘', items: rec });
      if (custom.list.length) sections.push({ id: 'custom', label: state.workspace?.name ?? 'Custom', icon: '⭐', items: custom.list.map((c) => ({ value: `:${c.name}:`, name: c.name })) });
      for (const c of EMOJI_CATEGORIES) sections.push({ id: c.id, label: c.label, icon: c.icon, items: emojiInCategory(c.id).map((e) => ({ value: e.emoji, name: e.names[0] })) });
    }
    const rows: Row[] = [];
    const heads: { id: string; icon: string; label: string; index: number }[] = [];
    for (const sec of sections) {
      heads.push({ id: sec.id, icon: sec.icon, label: sec.label, index: rows.length });
      rows.push({ kind: 'head', key: `h-${sec.id}`, label: sec.label });
      for (let i = 0; i < sec.items.length; i += cols) rows.push({ kind: 'row', key: `${sec.id}-${i}`, items: sec.items.slice(i, i + cols) });
    }
    return { rows, heads };
  }, [query, custom, recent, cols, state.workspace?.name]);

  function pick(it: Item) {
    noteEmojiUsed(it.value);
    onClose();
    onPick(it.value);
  }

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} onShow={() => setQuery('')} supportedOrientations={ALL_ORIENTATIONS}>
      <Pressable style={s.backdrop} onPress={onClose} accessibilityLabel="Close emoji picker" />
      <View style={[s.sheet, { width: sheetW, alignSelf: 'center', backgroundColor: t.card, height: Math.min(height * 0.72, 560), paddingBottom: insets.bottom }]}>
        <View style={[s.grabber, { backgroundColor: t.borderStrong }]} />
        <View style={s.top}>
          <Text style={{ fontSize: 17, fontWeight: '900', flex: 1 }} accessibilityRole="header">
            {title}
          </Text>
          <IconButton icon="x" accessibilityLabel="Close emoji picker" onPress={onClose} />
        </View>
        <View style={{ paddingHorizontal: 12, paddingBottom: 6 }}>
          <SearchField value={query} onChangeText={setQuery} placeholder={`Search ${title.toLowerCase()}`} accessibilityLabel="Search emoji" />
        </View>
        {!query ? (
          <View style={[s.cats, { borderBottomColor: t.border }]}>
            {heads.map((h) => (
              <Pressable
                key={h.id}
                onPress={() => list.current?.scrollToIndex({ index: h.index, animated: false })}
                accessibilityLabel={h.label}
                style={s.cat}
                accessibilityRole="button"
              >
                <Icon name={CAT_ICONS[h.id] ?? 'smile'} size={18} color={t.muted} />
              </Pressable>
            ))}
          </View>
        ) : null}
        <FlatList
          ref={list}
          data={rows}
          keyExtractor={(r) => r.key}
          keyboardShouldPersistTaps="handled"
          initialNumToRender={14}
          windowSize={7}
          onScrollToIndexFailed={(e) => list.current?.scrollToOffset({ offset: e.averageItemLength * e.index, animated: false })}
          contentContainerStyle={{ paddingHorizontal: 8, paddingBottom: 12 }}
          renderItem={({ item }) =>
            item.kind === 'head' ? (
              <Text style={[s.head, { color: t.muted }]}>{item.label}</Text>
            ) : (
              <View style={{ flexDirection: 'row' }}>
                {item.items.map((it) => (
                  <Pressable
                    key={it.value}
                    onPress={() => pick(it)}
                    accessibilityLabel={`:${it.name}:`}
                    style={({ pressed }) => [s.cell, { width: cell, height: cell }, pressed && { backgroundColor: t.chip }]}
                  >
                    <EmojiGlyph value={it.value} size={26} custom={custom.byName} />
                  </Pressable>
                ))}
              </View>
            )
          }
        />
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)' },
  sheet: { borderTopLeftRadius: 16, borderTopRightRadius: 16, paddingTop: 8 },
  grabber: { width: 36, height: 5, borderRadius: 3, alignSelf: 'center', marginBottom: 8 },
  top: { flexDirection: 'row', alignItems: 'center', paddingLeft: 16, paddingRight: 4 },
  search: { flex: 1, borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8, fontSize: 16 },
  close: { paddingHorizontal: 4, paddingVertical: 8 },
  cats: { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 12, paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth },
  cat: { width: 32, height: 36, alignItems: 'center', justifyContent: 'center' },
  head: { fontSize: 13, fontWeight: '900', paddingHorizontal: 4, paddingTop: 12, paddingBottom: 4 },
  cell: { alignItems: 'center', justifyContent: 'center', borderRadius: 8 },
});
