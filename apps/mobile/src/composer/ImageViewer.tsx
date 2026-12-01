import React, { useEffect, useRef, useState } from 'react';
import { FlatList, Image, Linking, Modal, Pressable, ScrollView, StatusBar, StyleSheet, View, useWindowDimensions } from 'react-native';
import { Text } from '../ui/Text';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { Attachment } from '@huddle/shared';
import { api } from '../api';
import { Icon } from '../ui/Icon';
import { useFileKey } from '../useFileKey';
import { ALL_ORIENTATIONS } from '../layout/adaptive';

/**
 * Full-screen image viewer. Swipe between images, pinch to zoom (iOS), tap ✕ to close.
 * "Open" hands the file to the system (browser) so it can be saved or shared.
 */
export function ImageViewer({ images, index, onClose }: { images: Attachment[]; index: number | null; onClose: () => void }) {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [current, setCurrent] = useState(index ?? 0);
  const list = useRef<FlatList<Attachment>>(null);
  useFileKey(); // scale

  useEffect(() => {
    if (index !== null) setCurrent(index);
  }, [index]);

  const cur = images[current];
  return (
    <Modal visible={index !== null} animationType="fade" onRequestClose={onClose} supportedOrientations={ALL_ORIENTATIONS}>
      <StatusBar barStyle="light-content" />
      <View style={s.bg}>
        <FlatList
          ref={list}
          data={images}
          horizontal
          pagingEnabled
          initialScrollIndex={index ?? 0}
          getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })}
          keyExtractor={(a) => a.id}
          showsHorizontalScrollIndicator={false}
          onMomentumScrollEnd={(e) => setCurrent(Math.round(e.nativeEvent.contentOffset.x / width))}
          renderItem={({ item }) => (
            <ScrollView
              style={{ width, height }}
              contentContainerStyle={s.page}
              maximumZoomScale={4}
              minimumZoomScale={1}
              centerContent
              showsHorizontalScrollIndicator={false}
              showsVerticalScrollIndicator={false}
            >
              <Image source={{ uri: api.fileUrl(item) }} style={{ width, height: height - insets.top - insets.bottom - 60 }} resizeMode="contain" accessibilityLabel={item.filename} />
            </ScrollView>
          )}
        />
        <View style={[s.bar, { paddingTop: insets.top + 6 }]}>
          <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Close image" hitSlop={12} style={s.btn}>
            <Icon name="x" size={20} color="#FFFFFF" />
          </Pressable>
          <View style={{ flex: 1, marginHorizontal: 8 }}>
            <Text numberOfLines={1} style={{ color: '#fff', fontWeight: '700', fontSize: 15 }}>
              {cur?.filename}
            </Text>
            {images.length > 1 ? (
              <Text style={{ color: '#bbb', fontSize: 12 }}>
                {current + 1} of {images.length}
              </Text>
            ) : null}
          </View>
          {cur ? (
            <Pressable onPress={() => Linking.openURL(api.fileUrl(cur))} accessibilityRole="button" accessibilityLabel="Open or save image" hitSlop={12} style={s.btn}>
              <Icon name="download" size={20} color="#FFFFFF" />
            </Pressable>
          ) : null}
        </View>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  bg: { flex: 1, backgroundColor: '#000' },
  page: { flexGrow: 1, alignItems: 'center', justifyContent: 'center' },
  bar: { position: 'absolute', left: 0, right: 0, top: 0, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingBottom: 8, backgroundColor: 'rgba(0,0,0,0.45)' },
  btn: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.15)' },
  btnText: { color: '#fff', fontSize: 16 },
});
