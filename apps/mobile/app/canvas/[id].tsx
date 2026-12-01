import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Linking, RefreshControl, ScrollView, View } from 'react-native';
import { Stack, useLocalSearchParams } from 'expo-router';
import { collabPath, type Canvas } from '@huddle/shared';
import { api, errorMessage } from '../../src/api';
import { webUrl } from '../../src/config';
import { subscribe } from '../../src/bus';
import { useStore } from '../../src/store';
import { useTheme } from '../../src/theme';
import { relative } from '../../src/time';
import { CanvasDocView } from '../../src/collab';
import { Empty, Loading, Notice, Text } from '../../src/components/ui';
import { readable } from '../../src/layout/adaptive';

/**
 * A canvas on mobile: rendered natively from the document JSON (read-only), with checklists you
 * can tick. Full editing happens in the browser ("Open in browser to edit").
 */
export default function CanvasScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const t = useTheme();
  const { state, actions } = useStore();
  const wid = state.workspace?.id;
  const [canvas, setCanvas] = useState<Canvas | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    if (!wid) return;
    try {
      setCanvas((await api.getCanvas(wid, id)).canvas);
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [wid, id]);
  useEffect(() => {
    load();
  }, [load]);
  // Live: anyone editing on the web changes the document; refetch (debounced) when it's renamed or re-shared.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Join the canvas room (read-only use: edits arrive as Yjs updates; we refetch the JSON).
    const sock = actions.getSocket();
    if (wid) sock?.emit('canvas.join', { workspaceId: wid, canvasId: id });
    const offUpdate = subscribe('canvas.update', (p: { canvasId: string }) => {
      if (p.canvasId !== id) return;
      clearTimeout(timer);
      timer = setTimeout(load, 1200);
    });
    const off = subscribe('canvas.meta', (p: { canvasId: string; deleted?: boolean }) => {
      if (p.canvasId !== id) return;
      if (p.deleted) setError('This canvas was deleted.');
      else {
        clearTimeout(timer);
        timer = setTimeout(load, 500);
      }
    });
    return () => {
      off();
      offUpdate();
      clearTimeout(timer);
      sock?.emit('canvas.leave', { canvasId: id });
    };
  }, [id, wid, load, actions]);

  async function toggle(index: number, checked: boolean) {
    if (!wid || !canvas) return;
    try {
      const r = await api.toggleCanvasChecklist(wid, canvas.id, index, checked);
      setCanvas({ ...canvas, doc: r.doc });
    } catch (e) {
      Alert.alert('Could not update', errorMessage(e));
    }
  }

  if (error) return <Empty icon="lock" title="Can’t open this canvas" body={error} />;
  if (!canvas || !wid) return <Loading />;
  const editor = canvas.updatedBy ? state.members[canvas.updatedBy]?.displayName : null;
  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <Stack.Screen options={{ title: canvas.title }} />
      <ScrollView
        contentContainerStyle={[{ padding: 16, paddingBottom: 48, gap: 12 }, readable()]}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => (setRefreshing(true), load().finally(() => setRefreshing(false)))} />}
      >
        <Text style={{ fontSize: 26, fontWeight: '900', color: t.text }}>{canvas.title}</Text>
        <Text style={{ color: t.muted, fontSize: 13 }}>
          {canvas.level === 'view' ? 'View only · ' : ''}Updated {relative(canvas.updatedAt)}
          {editor ? ` by ${editor}` : ''}
        </Text>
        <Notice icon="external-link" onPress={() => Linking.openURL(`${webUrl()}${collabPath(wid, 'canvas', canvas.id)}`).catch(() => {})}>
          {canvas.level === 'edit' ? 'Open in browser to edit. You can tick checklist items here.' : 'Open in browser to see it in full.'}
        </Notice>
        {(canvas.doc.content ?? []).length === 0 ? (
          <Text style={{ color: t.muted }}>This canvas is empty.</Text>
        ) : (
          <CanvasDocView doc={canvas.doc} members={state.members} onToggleTask={canvas.level === 'edit' ? toggle : undefined} />
        )}
      </ScrollView>
    </View>
  );
}
