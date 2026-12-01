import React, { useEffect, useState } from 'react';
import { Dimensions, View, useWindowDimensions, type ModalProps, type StyleProp, type ViewProps, type ViewStyle } from 'react-native';
import { addHingeListener, getHinge, type HingeStatus } from 'expo-hinge';
import { foldFromHinge, isWide, READABLE_WIDTH, type Fold } from '@huddle/shared';

/**
 * Window-size driven layout (iPhone Duo inner/outer display, Android foldables and tablets,
 * landscape). Everything here is re-evaluated live as the window resizes; nothing looks at the
 * device idiom or the interface orientation. The math lives in @huddle/shared (adaptive.ts).
 */

/**
 * The hinge status only (not the angle), so layout re-renders when the device starts or stops
 * being partially folded, not on every degree. `null` without a hinge (and on web).
 */
export function useHingeStatus(): HingeStatus | null {
  const [status, setStatus] = useState<HingeStatus | null>(() => getHinge()?.status ?? null);
  useEffect(() => {
    setStatus(getHinge()?.status ?? null);
    const sub = addHingeListener((e) => setStatus(e.hinge?.status ?? null));
    return () => sub.remove();
  }, []);
  return status;
}

export type Adaptive = {
  width: number;
  height: number;
  /** Regular width: show list + detail side by side. */
  wide: boolean;
  /** The fold crossing the window while partially folded, in window coordinates. */
  fold: Fold | null;
};

export function useAdaptive(): Adaptive {
  const { width, height } = useWindowDimensions();
  const status = useHingeStatus();
  // Read on each render (renders follow window changes); never cached at module scope.
  const screen = Dimensions.get('screen');
  const fold = foldFromHinge(status ? { status } : null, { width, height }, screen);
  return { width, height, wide: isWide(width), fold };
}

/** Style that centres a column at a readable width on wide windows (no effect on phones). */
export const readable = (maxWidth = READABLE_WIDTH): ViewStyle => ({ width: '100%', maxWidth, alignSelf: 'center' });

/** A centred column, at most `maxWidth` wide: forms, settings, profile, sign-in. */
export function ReadableColumn({ maxWidth = READABLE_WIDTH, style, ...rest }: ViewProps & { maxWidth?: number; style?: StyleProp<ViewStyle> }) {
  return <View style={[readable(maxWidth), style]} {...rest} />;
}

/**
 * For every <Modal>: React Native's iOS Modal only supports portrait unless told otherwise, which
 * would rotate a landscape window (or the iPhone Duo inner display) back to portrait.
 */
export const ALL_ORIENTATIONS: ModalProps['supportedOrientations'] = ['portrait', 'portrait-upside-down', 'landscape', 'landscape-left', 'landscape-right'];
