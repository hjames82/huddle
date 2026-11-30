import React, { createContext, forwardRef, useContext } from 'react';
import {
  Platform,
  StyleSheet,
  Text as RNText,
  TextInput as RNTextInput,
  type TextInputProps,
  type TextProps,
  type TextStyle,
} from 'react-native';
import { fonts, useTheme } from '../theme';

/**
 * Manrope everywhere (v2). Custom fonts can't be bolded with fontWeight on Android, so each weight
 * maps to its own font file; nested Text inherits its parent's weight through context.
 * Weights: 400 regular, 500 medium, 600 semibold, 700 bold, 800+ extra bold (legacy '900' too).
 */
type Face = { weight: 400 | 500 | 600 | 700 | 800; italic: boolean };
const Inherited = createContext<Face | null>(null);

function weightOf(w: TextStyle['fontWeight'] | undefined, base: Face['weight']): Face['weight'] {
  if (w === undefined) return base;
  if (w === 'bold') return 700;
  if (w === 'normal') return 400;
  const n = typeof w === 'number' ? w : parseInt(String(w), 10);
  if (Number.isNaN(n)) return base;
  return n >= 800 ? 800 : n >= 700 ? 700 : n >= 600 ? 600 : n >= 500 ? 500 : 400;
}

function family(f: Face) {
  if (f.weight === 800) return fonts.black;
  if (f.weight === 700) return fonts.bold;
  if (f.weight === 600) return fonts.semibold;
  if (f.weight === 500) return fonts.medium;
  return fonts.regular;
}

/**
 * polish: Dynamic Type. Text follows the system font size, capped so layouts built for one line
 * don't break at the largest accessibility sizes (pass maxFontSizeMultiplier to override).
 */
export const MAX_FONT_SCALE = 1.8;
export const MAX_INPUT_FONT_SCALE = 1.5;

export const Text = forwardRef<React.ComponentRef<typeof RNText>, TextProps>(function Text({ style, children, maxFontSizeMultiplier = MAX_FONT_SCALE, ...rest }, ref) {
  const t = useTheme();
  const parent = useContext(Inherited);
  const flat = (StyleSheet.flatten(style) ?? {}) as TextStyle;
  // Monospace and other explicit families are left alone.
  if (flat.fontFamily) {
    return (
      <RNText ref={ref} maxFontSizeMultiplier={maxFontSizeMultiplier} {...rest} style={[parent ? null : { color: t.text }, style]}>
        {children}
      </RNText>
    );
  }
  const face: Face = {
    weight: weightOf(flat.fontWeight, parent?.weight ?? 400),
    italic: flat.fontStyle ? flat.fontStyle === 'italic' : (parent?.italic ?? false),
  };
  // No italic Manrope faces: keep fontStyle so the platform slants the upright face.
  const own = [parent ? null : { color: t.text }, style, { fontFamily: family(face), fontWeight: 'normal' as const, fontStyle: face.italic ? ('italic' as const) : ('normal' as const) }];
  const nested = typeof children !== 'string' && typeof children !== 'number';
  return (
    <RNText ref={ref} maxFontSizeMultiplier={maxFontSizeMultiplier} {...rest} style={own}>
      {nested ? <Inherited.Provider value={face}>{children}</Inherited.Provider> : children}
    </RNText>
  );
});

export const TextInput = forwardRef<React.ComponentRef<typeof RNTextInput>, TextInputProps>(function TextInput({ style, ...rest }, ref) {
  const t = useTheme();
  const flat = (StyleSheet.flatten(style) ?? {}) as TextStyle;
  const fam = flat.fontFamily ?? family({ weight: weightOf(flat.fontWeight, 400), italic: false });
  return (
    <RNTextInput
      ref={ref}
      placeholderTextColor={t.faint}
      selectionColor={t.accent}
      maxFontSizeMultiplier={MAX_INPUT_FONT_SCALE}
      {...rest}
      // Web: no browser focus ring inside our own fields (they show focus with their border).
      style={[{ color: t.text }, style, { fontFamily: fam, fontWeight: 'normal' }, Platform.OS === 'web' ? ({ outlineStyle: 'none' } as unknown as TextStyle) : null]}
    />
  );
});
