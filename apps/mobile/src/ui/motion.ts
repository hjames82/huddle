import { useEffect, useState } from 'react';
import { AccessibilityInfo } from 'react-native';

/**
 * polish: the OS "Reduce motion" setting, read once and kept current for the whole app.
 * `motion(ms)` gives 0 while it's on, so slides and fades become instant.
 */
let reduced = false;
const listeners = new Set<(v: boolean) => void>();
AccessibilityInfo.isReduceMotionEnabled?.()
  .then((v) => {
    reduced = !!v;
    listeners.forEach((l) => l(reduced));
  })
  .catch(() => {});
try {
  AccessibilityInfo.addEventListener?.('reduceMotionChanged', (v: boolean) => {
    reduced = !!v;
    listeners.forEach((l) => l(reduced));
  });
} catch {
  /* not supported on this platform */
}

export const motion = (ms: number) => (reduced ? 0 : ms);
export const isReduceMotion = () => reduced;

export function useReducedMotion() {
  const [v, setV] = useState(reduced);
  useEffect(() => {
    listeners.add(setV);
    setV(reduced);
    return () => {
      listeners.delete(setV);
    };
  }, []);
  return v;
}
