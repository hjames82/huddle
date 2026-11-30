import React, { createContext, forwardRef, useContext } from 'react';
import {
  StyleSheet,
  Text as RNText,
  TextInput as RNTextInput,
  type TextInputProps,
  type TextProps,
  type TextStyle,
} from 'react-native';
import { fonts, useTheme } from '../theme';

/**
 * Lato everywhere. Custom fonts can't be bolded with fontWeight on Android, so each weight
 * maps to its own font file; nested Text inherits its parent's weight through context.
 */
type Face = { weight: 400 | 700 | 900; italic: boolean };
const Inherited = createContext<Face | null>(null);

function weightOf(w: TextStyle['fontWeight'] | undefined, base: Face['weight']): Face['weight'] {
  if (w === undefined) return base;
  if (w === 'bold') return 700;
  if (w === 'normal') return 400;
  const n = typeof w === 'number' ? w : parseInt(String(w), 10);
  if (Number.isNaN(n)) return base;
  return n >= 800 ? 900 : n >= 600 ? 700 : 400;
}

function family(f: Face) {
  if (f.weight === 900) return f.italic ? fonts.blackItalic : fonts.black;
  if (f.weight === 700) return f.italic ? fonts.boldItalic : fonts.bold;
  return f.italic ? fonts.italic : fonts.regular;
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
  const own = [parent ? null : { color: t.text }, style, { fontFamily: family(face), fontWeight: 'normal' as const, fontStyle: 'normal' as const }];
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
      style={[{ color: t.text }, style, { fontFamily: fam, fontWeight: 'normal' }]}
    />
  );
});
