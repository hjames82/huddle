import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, Image, Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import { SHEET_MAX_WIDTH, gifAlt, gifFit, type Ephemeral, type Gif, type GifPreview, type Message } from '@huddle/shared';
import { api, errorMessage } from '../api';
import { useStore } from '../store';
import { useTheme } from '../theme';
import { useOptionalCommands } from '../commands';
import { useOptionalGiphy, useReduceMotion } from '../giphy';
import { Text } from '../ui/Text';
import { Icon } from '../ui/Icon';
import { Sheet } from '../ui/Sheet';
import { Button, SearchField, SwitchRow } from '../ui/primitives';

/** "Powered by GIPHY", required by GIPHY's terms wherever their GIFs appear. */
export function GiphyAttribution() {
  const t = useTheme();
  return (
    <Text style={{ color: t.faint, fontSize: 11 }} accessibilityLabel="Powered by GIPHY">
      Powered by <Text style={{ color: t.muted, fontSize: 11, fontWeight: '900', letterSpacing: 0.6 }}>GIPHY</Text>
    </Text>
  );
}

/** A GIF in a message. Still frame first when autoplay is off or Reduce Motion is on; tap to play or pause. */
export function GifView({ gif, maxW = 260, maxH = 200 }: { gif: Gif; maxW?: number; maxH?: number }) {
  const t = useTheme();
  const g = useOptionalGiphy();
  const reduce = useReduceMotion();
  const auto = (g?.autoplay ?? true) && !reduce;
  const [playing, setPlaying] = useState(auto);
  useEffect(() => setPlaying(auto), [auto]);
  const size = gifFit(gif, maxW, maxH);
  const alt = gifAlt(gif);
  return (
    <View style={{ marginTop: 6, gap: 3, alignSelf: 'flex-start' }}>
      <Pressable
        onPress={() => setPlaying((p) => !p)}
        accessibilityRole="imagebutton"
        accessibilityLabel={alt}
        accessibilityHint={playing ? 'Double-tap to pause' : 'Double-tap to play'}
        style={[s.frame, { width: size.width, height: size.height, borderColor: t.border, backgroundColor: t.chip }]}
      >
        <Image source={{ uri: playing ? gif.url : gif.stillUrl }} style={{ width: size.width, height: size.height }} resizeMode="cover" />
        {!playing ? (
          <View style={s.play}>
            <Icon name="play" size={12} color="#FFFFFF" />
            <Text style={{ color: '#FFFFFF', fontSize: 11, fontWeight: '900' }}>GIF</Text>
          </View>
        ) : null}
      </Pressable>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: size.width }}>
        <Text numberOfLines={1} style={{ color: t.muted, fontSize: 11, flexShrink: 1 }}>
          {gif.title.replace(/\s+GIF(\s+by\s+.+)?$/i, '') || 'GIF'}
        </Text>
        <GiphyAttribution />
      </View>
    </View>
  );
}

/** Bottom sheet with GIPHY search and trending grid. */
export function GifSheet({ visible, onClose, onPick }: { visible: boolean; onClose: () => void; onPick: (g: Gif) => Promise<void> }) {
  const t = useTheme();
  const { state } = useStore();
  const wid = state.workspace?.id;
  const reduce = useReduceMotion();
  const { width, height } = useWindowDimensions();
  const [q, setQ] = useState('');
  const [items, setItems] = useState<Gif[]>([]);
  const [next, setNext] = useState<number | null>(0);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const seq = useRef(0);
  const query = q.trim();
  const col = Math.floor((Math.min(width, SHEET_MAX_WIDTH) - 16 * 2 - 8) / 2); // the sheet's width (centred on wide windows)

  const load = useCallback(
    async (offset: number, reset: boolean) => {
      if (!wid) return;
      const my = ++seq.current;
      setLoading(true);
      setErr(null);
      try {
        const r = query ? await api.searchGifs(wid, query, { offset }) : await api.trendingGifs(wid, { offset });
        if (my !== seq.current) return;
        setItems((l) => (reset ? r.gifs : [...l, ...r.gifs.filter((g) => !l.some((x) => x.id === g.id))]));
        setNext(r.next);
      } catch (e) {
        if (my === seq.current) setErr(errorMessage(e));
      } finally {
        if (my === seq.current) setLoading(false);
      }
    },
    [wid, query],
  );
  useEffect(() => {
    if (!visible) return;
    const h = setTimeout(() => load(0, true), query ? 350 : 0);
    return () => clearTimeout(h);
  }, [visible, load, query]);

  async function pick(g: Gif) {
    setBusy(g.id);
    try {
      await onPick(g);
      setQ('');
      onClose();
    } catch (e) {
      Alert.alert('Could not send the GIF', errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Sheet visible={visible} onClose={onClose} title="GIFs" scroll={false} maxHeight={0.9}>
      <View style={{ paddingHorizontal: 16, paddingBottom: 8 }}>
        <SearchField value={q} onChangeText={setQ} placeholder="Search GIPHY" accessibilityLabel="Search GIFs" maxLength={50} />
        <Text style={{ color: t.muted, fontSize: 13, fontWeight: '900', marginTop: 10 }}>{query ? `Results for “${query}”` : 'Trending'}</Text>
      </View>
      <FlatList
        data={items}
        numColumns={2}
        keyExtractor={(g) => g.id}
        style={{ height: height * 0.55 }}
        contentContainerStyle={{ paddingHorizontal: 16, gap: 8 }}
        columnWrapperStyle={{ gap: 8 }}
        keyboardShouldPersistTaps="handled"
        onEndReachedThreshold={0.4}
        onEndReached={() => !loading && next !== null && load(next, false)}
        ListEmptyComponent={
          loading ? (
            <ActivityIndicator style={{ marginTop: 24 }} />
          ) : (
            <Text style={{ color: t.muted, textAlign: 'center', marginTop: 24 }}>{err ?? 'No GIFs found. Try other words.'}</Text>
          )
        }
        renderItem={({ item: g }) => (
          <Pressable
            onPress={() => pick(g)}
            disabled={!!busy}
            accessibilityRole="button"
            accessibilityLabel={`Send ${gifAlt(g)}`}
            style={({ pressed }) => [s.cell, { width: col, height: Math.round(col * 0.7), backgroundColor: t.chip, opacity: pressed ? 0.8 : 1 }]}
          >
            <Image source={{ uri: reduce ? g.stillUrl : g.url }} style={StyleSheet.absoluteFill} resizeMode="cover" />
            {busy === g.id ? (
              <View style={[StyleSheet.absoluteFill, s.sending]}>
                <ActivityIndicator color="#FFFFFF" />
              </View>
            ) : null}
          </Pressable>
        )}
      />
      <View style={[s.foot, { borderTopColor: t.border }]}>
        {err && items.length ? <Text style={{ color: t.danger, fontSize: 13, flex: 1 }}>{err}</Text> : <View style={{ flex: 1 }} />}
        <GiphyAttribution />
      </View>
    </Sheet>
  );
}

/** Composer toolbar button; hidden when GIFs aren't available in this workspace. */
export function GifComposerButton({ channelId, parentId, onSent }: { channelId: string; parentId?: string; onSent?: (m: Message) => void }) {
  const t = useTheme();
  const g = useOptionalGiphy();
  const { state, actions } = useStore();
  const [open, setOpen] = useState(false);
  const wid = state.workspace?.id;
  if (!g?.gifs.available || !wid) return null;
  return (
    <>
      <Pressable onPress={() => setOpen(true)} accessibilityRole="button" accessibilityLabel="Send a GIF" style={({ pressed }) => [s.tool, pressed && { backgroundColor: t.chip }]}>
        <View style={[s.gifGlyph, { borderColor: t.muted }]}>
          <Text style={{ color: t.muted, fontSize: 9, fontWeight: '900', letterSpacing: 0.3 }}>GIF</Text>
        </View>
      </Pressable>
      <GifSheet
        visible={open}
        onClose={() => setOpen(false)}
        onPick={async (gif) => {
          const { message } = await api.postGif(wid, channelId, { gif, parentId });
          actions.dispatch({ type: 'message', message });
          onSent?.(message);
        }}
      />
    </>
  );
}

/** `/giphy` preview, only visible to you: Send / Shuffle / Cancel. */
export function GiphyEphemeral({ e, preview }: { e: Ephemeral; preview: GifPreview }) {
  const t = useTheme();
  const cx = useOptionalCommands();
  const { actions } = useStore();
  const [gif, setGif] = useState(preview.gif);
  const [busy, setBusy] = useState<'send' | 'shuffle' | null>(null);
  const seen = useRef(new Set([preview.gif.id]));

  async function send() {
    setBusy('send');
    try {
      const { message } = await api.postGif(e.workspaceId, e.channelId, { gif, parentId: e.parentId });
      actions.dispatch({ type: 'message', message });
      cx?.dismissEphemeral(e.id);
    } catch (x) {
      Alert.alert('Could not send the GIF', errorMessage(x));
      setBusy(null);
    }
  }
  async function shuffle() {
    setBusy('shuffle');
    try {
      const r = await api.searchGifs(e.workspaceId, preview.query, { limit: 25 });
      let pool = r.gifs.filter((x) => !seen.current.has(x.id));
      if (!pool.length) {
        seen.current = new Set([gif.id]);
        pool = r.gifs.filter((x) => x.id !== gif.id);
      }
      if (pool.length) {
        const pick = pool[Math.floor(Math.random() * pool.length)];
        seen.current.add(pick.id);
        setGif(pick);
      }
    } catch (x) {
      Alert.alert('Could not shuffle', errorMessage(x));
    } finally {
      setBusy(null);
    }
  }
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ color: t.muted, fontSize: 13 }}>
        <Text style={{ fontWeight: '900', color: t.muted, fontSize: 13 }}>/giphy</Text> {preview.query}
      </Text>
      <GifView gif={gif} maxW={240} maxH={170} />
      <View style={{ flexDirection: 'row', gap: 8, marginTop: 4 }}>
        <Button size="sm" title="Send" onPress={send} loading={busy === 'send'} disabled={!!busy} />
        <Button size="sm" kind="secondary" icon="shuffle" title="Shuffle" onPress={shuffle} loading={busy === 'shuffle'} disabled={!!busy} />
        <Button size="sm" kind="ghost" title="Cancel" onPress={() => cx?.dismissEphemeral(e.id)} disabled={busy === 'send'} />
      </View>
    </View>
  );
}

/** Appearance → "Autoplay GIFs". */
export function AutoplayGifsRow() {
  const g = useOptionalGiphy();
  if (!g) return null;
  return (
    <SwitchRow
      title="Autoplay GIFs"
      subtitle="When off, GIFs show a still frame until you tap them. With Reduce Motion on, they never play on their own."
      value={g.autoplay}
      onValueChange={(v) => g.setAutoplay(v).catch((e) => Alert.alert('Could not save', errorMessage(e)))}
    />
  );
}

const s = StyleSheet.create({
  frame: { borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  play: { position: 'absolute', left: 8, bottom: 8, flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 12, backgroundColor: 'rgba(0,0,0,0.66)' },
  cell: { borderRadius: 8, overflow: 'hidden' },
  sending: { backgroundColor: 'rgba(0,0,0,0.5)', alignItems: 'center', justifyContent: 'center' },
  foot: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingTop: 8, borderTopWidth: StyleSheet.hairlineWidth, marginTop: 8 },
  tool: { minWidth: 36, height: 36, borderRadius: 17, paddingHorizontal: 6, alignItems: 'center', justifyContent: 'center' },
  gifGlyph: { borderWidth: 1.6, borderRadius: 4, paddingHorizontal: 3, paddingVertical: 1 },
});
