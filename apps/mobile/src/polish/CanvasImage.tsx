import React, { useEffect, useState } from 'react';
import { Image, Pressable, View } from 'react-native';
import { api } from '../api';
import { useFileKey } from '../useFileKey';
import { useTheme } from '../theme';
import { Icon } from '../ui/Icon';
import { Text } from '../ui/Text';

/**
 * polish: an image in a canvas, loaded from its signed file URL (scale: ?fk=, short-lived, never the
 * session token) — the same on native and Expo web, which can't send headers for <img>. Keeps its aspect ratio.
 */
export function CanvasImage({ attrs, fallbackCanvasId }: { attrs: Record<string, unknown> | undefined; fallbackCanvasId?: string }) {
  const t = useTheme();
  const fileId = typeof attrs?.fileId === 'string' ? attrs.fileId : null;
  const canvasId = typeof attrs?.canvasId === 'string' ? attrs.canvasId : fallbackCanvasId ?? null;
  const wid = typeof attrs?.workspaceId === 'string' ? attrs.workspaceId : null;
  const alt = typeof attrs?.alt === 'string' && attrs.alt ? attrs.alt : 'Image';
  const [ratio, setRatio] = useState(16 / 9);
  const [failed, setFailed] = useState(false);
  useFileKey(); // re-sign when the file key rotates
  const uri = fileId && canvasId && wid ? api.canvasFileUrl(wid, canvasId, fileId) : null;
  const source = uri ? { uri } : null;
  // The signature changes with each key; keep the image identity on the file itself.
  const ident = fileId && canvasId ? `${canvasId}/${fileId}` : null;

  useEffect(() => {
    if (!uri) return;
    const ok = (w: number, h: number) => w && h && setRatio(Math.max(0.3, Math.min(3, w / h)));
    Image.getSize(uri, ok, () => setFailed(true));
  }, [ident]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!source || failed)
    return (
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, padding: 12, borderRadius: 8, backgroundColor: t.chip }}>
        <Icon name="image" size={16} />
        <Text style={{ color: t.muted, fontSize: 13 }}>{failed ? 'This image couldn’t be loaded' : alt}</Text>
      </View>
    );
  return (
    <Pressable accessibilityRole="image" accessibilityLabel={alt} disabled>
      <Image source={source} style={{ width: '100%', aspectRatio: ratio, borderRadius: 8, backgroundColor: t.surface }} resizeMode="contain" onError={() => setFailed(true)} />
    </Pressable>
  );
}
