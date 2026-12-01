import React, { createContext, forwardRef, useCallback, useContext, useRef, useState } from 'react';
import { View, useWindowDimensions, type HostInstance, type LayoutChangeEvent, type StyleProp, type ViewProps, type ViewStyle } from 'react-native';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { READABLE_WIDTH } from '@huddle/shared';
import { KeyboardAwareScrollView, useReanimatedKeyboardAnimation, type KeyboardAwareScrollViewProps, type KeyboardAwareScrollViewRef } from 'react-native-keyboard-controller';

/**
 * Keyboard handling, one way on iOS and Android (Android is edge-to-edge, so the window no longer
 * resizes for the keyboard): the field you are typing in stays visible above the keyboard.
 */

/** Bottom padding the content inside a KeyboardAvoid still owes the safe area (see below). */
const SafeBottom = createContext<number | null>(null);

/**
 * The bottom safe-area padding for content at the bottom of a KeyboardAvoid (a composer). Full
 * screens pad the whole inset. In a tab's detail pane the container may already end above the
 * tab bar / system bars (Android native tabs pad their content), so only the part of the inset
 * the container doesn't already clear is returned. Outside a KeyboardAvoid: the inset.
 */
export function useSafeBottom(min = 4): number {
  const insets = useSafeAreaInsets();
  const v = useContext(SafeBottom);
  return Math.max(v ?? insets.bottom, min);
}

/** Pads its content by useSafeBottom(): the bar at the bottom of a KeyboardAvoid (composer). */
export function SafeBottomView({ min = 4, style, ...rest }: ViewProps & { min?: number; style?: StyleProp<ViewStyle> }) {
  const pb = useSafeBottom(min);
  return <View style={[style, { paddingBottom: pb }]} {...rest} />;
}

/**
 * A screen-height container whose content ends at the top of the keyboard: chat screens
 * (message list + composer), full screen or in a detail pane. The bottom safe-area inset that
 * the content pads (useSafeBottom) is subtracted while the keyboard is open, and so is any space
 * between the container and the bottom of the window (tab bar, system bars), measured on layout
 * so it follows the window as it resizes, folds and rotates.
 */
export function KeyboardAvoid({ style, children, subtractInset = true, onLayout, ...rest }: ViewProps & { style?: StyleProp<ViewStyle>; subtractInset?: boolean }) {
  const { height } = useReanimatedKeyboardAnimation();
  const insets = useSafeAreaInsets();
  const win = useWindowDimensions();
  const ref = useRef<HostInstance>(null);
  const [gap, setGap] = useState(0);
  const measure = useCallback(
    (e: LayoutChangeEvent) => {
      onLayout?.(e);
      ref.current?.measureInWindow((_x, y, _w, h) => {
        if (!Number.isFinite(y) || !Number.isFinite(h) || h <= 0) return;
        setGap(Math.max(0, Math.round(win.height - (y + h))));
      });
    },
    [onLayout, win.height],
  );
  const owed = Math.max(0, insets.bottom - gap);
  const sub = (subtractInset ? owed : 0) + gap;
  const pad = useAnimatedStyle(() => ({ paddingBottom: Math.max(0, -height.value - sub) }), [sub]);
  return (
    <SafeBottom.Provider value={owed}>
      <Animated.View ref={ref} onLayout={measure} style={[{ flex: 1 }, style, pad]} {...rest}>
        {children}
      </Animated.View>
    </SafeBottom.Provider>
  );
}

/**
 * Scrolling form: when a field is focused (or its caret moves while typing) it is scrolled into
 * view above the keyboard, with room to spare. Drop-in for ScrollView.
 */
export const FormScroll = forwardRef<KeyboardAwareScrollViewRef, KeyboardAwareScrollViewProps & { fullWidth?: boolean }>(function FormScroll(
  { bottomOffset = 32, keyboardShouldPersistTaps = 'handled', keyboardDismissMode = 'interactive', fullWidth, contentContainerStyle, ...props },
  ref,
) {
  return (
    <KeyboardAwareScrollView
      ref={ref}
      bottomOffset={bottomOffset}
      keyboardShouldPersistTaps={keyboardShouldPersistTaps}
      keyboardDismissMode={keyboardDismissMode}
      // Forms are a centred, readable column on wide windows (iPhone Duo inner display, landscape,
      // tablets); the scroll view itself still spans the window so it scrolls from anywhere.
      contentContainerStyle={fullWidth ? contentContainerStyle : [READABLE, contentContainerStyle]}
      {...props}
    />
  );
});

const READABLE: ViewStyle = { width: '100%', maxWidth: READABLE_WIDTH, alignSelf: 'center' };
