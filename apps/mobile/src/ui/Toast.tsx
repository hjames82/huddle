import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Animated, Platform, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Text } from './Text';
import { Icon, type IconName } from './Icon';
import { motion } from './motion'; // polish: Reduce Motion

type Toast = { id: number; text: string; icon?: IconName };
const Ctx = createContext<(text: string, icon?: IconName) => void>(() => {});

/** Small confirmation pill near the bottom of the screen ("Link copied"). */
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toast, setToast] = useState<Toast | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const show = useCallback((text: string, icon?: IconName) => {
    if (timer.current) clearTimeout(timer.current);
    setToast({ id: Date.now(), text, icon });
    timer.current = setTimeout(() => setToast(null), 2600);
  }, []);
  return (
    <Ctx.Provider value={show}>
      {children}
      {toast ? <ToastView key={toast.id} toast={toast} /> : null}
    </Ctx.Provider>
  );
}

function ToastView({ toast }: { toast: Toast }) {
  const insets = useSafeAreaInsets();
  const a = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(a, { toValue: 1, duration: motion(180), useNativeDriver: Platform.OS !== 'web' }).start();
  }, [a]);
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { justifyContent: 'flex-end', alignItems: 'center', paddingBottom: insets.bottom + 96 }]}>
      <Animated.View
        accessibilityLiveRegion="polite"
        accessibilityRole="alert"
        style={[s.toast, { opacity: a, transform: [{ translateY: a.interpolate({ inputRange: [0, 1], outputRange: [12, 0] }) }] }]}
      >
        <Icon name={toast.icon ?? 'check-circle'} size={16} color="#FFFFFF" />
        <Text style={{ color: '#FFFFFF', fontSize: 15, fontWeight: '700' }}>{toast.text}</Text>
      </Animated.View>
    </View>
  );
}

export function useToast() {
  return useContext(Ctx);
}

const s = StyleSheet.create({
  toast: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#1F2328',
    borderRadius: 22,
    paddingHorizontal: 16,
    paddingVertical: 11,
    maxWidth: 340,
    shadowColor: '#000',
    shadowOpacity: 0.25,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 8,
  },
});
