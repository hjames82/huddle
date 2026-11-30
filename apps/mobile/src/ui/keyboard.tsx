import React, { forwardRef } from 'react';
import type { StyleProp, ViewProps, ViewStyle } from 'react-native';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { KeyboardAwareScrollView, useReanimatedKeyboardAnimation, type KeyboardAwareScrollViewProps, type KeyboardAwareScrollViewRef } from 'react-native-keyboard-controller';

/**
 * Keyboard handling, one way on iOS and Android (Android is edge-to-edge, so the window no longer
 * resizes for the keyboard): the field you are typing in stays visible above the keyboard.
 */

/**
 * A screen-height container whose content ends at the top of the keyboard: chat screens
 * (message list + composer). Bottom-anchored content that already pads the safe-area inset
 * keeps its spacing because that inset is subtracted while the keyboard is open.
 */
export function KeyboardAvoid({ style, children, subtractInset = true, ...rest }: ViewProps & { style?: StyleProp<ViewStyle>; subtractInset?: boolean }) {
  const { height } = useReanimatedKeyboardAnimation();
  const insets = useSafeAreaInsets();
  const sub = subtractInset ? insets.bottom : 0;
  const pad = useAnimatedStyle(() => ({ paddingBottom: Math.max(0, -height.value - sub) }), [sub]);
  return (
    <Animated.View style={[{ flex: 1 }, style, pad]} {...rest}>
      {children}
    </Animated.View>
  );
}

/**
 * Scrolling form: when a field is focused (or its caret moves while typing) it is scrolled into
 * view above the keyboard, with room to spare. Drop-in for ScrollView.
 */
export const FormScroll = forwardRef<KeyboardAwareScrollViewRef, KeyboardAwareScrollViewProps>(function FormScroll(
  { bottomOffset = 32, keyboardShouldPersistTaps = 'handled', keyboardDismissMode = 'interactive', ...props },
  ref,
) {
  return (
    <KeyboardAwareScrollView
      ref={ref}
      bottomOffset={bottomOffset}
      keyboardShouldPersistTaps={keyboardShouldPersistTaps}
      keyboardDismissMode={keyboardDismissMode}
      {...props}
    />
  );
});
