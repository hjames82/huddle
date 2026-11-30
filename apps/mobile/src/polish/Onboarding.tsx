import React, { useEffect, useState } from 'react';
import { Pressable, View } from 'react-native';
import { router } from 'expo-router';
import { ONBOARDING_STEPS, type OnboardingState, type OnboardingStepId } from '@huddle/shared';
import { api } from '../api';
import { useStore } from '../store';
import { useTheme } from '../theme';
import { Button, IconButton } from '../ui/primitives';
import { Icon } from '../ui/Icon';
import { Text } from '../ui/Text';

/** polish: first-run checklist for owners of a new workspace (Today tab). Same steps as the web; synced. */
export function OnboardingChecklist() {
  const t = useTheme();
  const { state } = useStore();
  const ws = state.workspace;
  const [s, setS] = useState<OnboardingState | null>(null);
  useEffect(() => {
    if (!ws || ws.role !== 'owner') return;
    let live = true;
    api.onboarding(ws.id).then((r) => live && setS(r.onboarding), () => {});
    return () => {
      live = false;
    };
  }, [ws?.id, ws?.role]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!ws || !s || !s.eligible || s.dismissed) return null;
  const done = new Set(s.done);
  if (done.size === ONBOARDING_STEPS.length) return null;
  const set = (b: { step?: OnboardingStepId; done?: boolean; dismissed?: boolean }) => api.updateOnboarding(ws.id, b).then((r) => setS(r.onboarding), () => {});
  const go: Partial<Record<OnboardingStepId, { label: string; run: () => void }>> = {
    invite: { label: 'Invite', run: () => router.push('/invite-people') },
    channel: { label: 'Create', run: () => router.push('/new-channel') },
    email: { label: 'Mark done', run: () => void set({ step: 'email' }) },
    mobile: { label: 'Done', run: () => void set({ step: 'mobile' }) },
    today: { label: 'Got it', run: () => void set({ step: 'today' }) },
  };
  const hint = (id: OnboardingStepId, h: string) =>
    id === 'mobile' ? 'You’re on it. It ticks itself once notifications are on.' : id === 'today' ? 'This tab: DMs, mentions and reminders that need you. Swipe to triage.' : id === 'email' ? 'Ask whoever runs your server to connect email (Platform → Integrations).' : h;

  return (
    <View style={{ margin: 16, marginBottom: 4, borderWidth: 1, borderColor: t.border, borderRadius: 12, backgroundColor: t.card, paddingVertical: 10 }} accessibilityLabel="Setup checklist">
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 14, paddingRight: 4 }}>
        <Icon name="flag" size={16} color={t.accentInk} />
        <Text style={{ fontWeight: '900', fontSize: 16, flex: 1 }} accessibilityRole="header">
          Get {ws.name} ready · {done.size}/{ONBOARDING_STEPS.length}
        </Text>
        <IconButton icon="x" accessibilityLabel="Dismiss checklist" onPress={() => void set({ dismissed: true })} />
      </View>
      {ONBOARDING_STEPS.map((st) => {
        const isDone = done.has(st.id);
        const a = go[st.id];
        return (
          <View key={st.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingVertical: 6 }}>
            <Pressable
              onPress={() => void set({ step: st.id, done: !isDone })}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: isDone }}
              accessibilityLabel={st.title}
              hitSlop={10}
              style={{ width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: isDone ? t.successFill : t.inputBorder, backgroundColor: isDone ? t.successFill : 'transparent', alignItems: 'center', justifyContent: 'center' }}
            >
              {isDone ? <Icon name="check" size={13} color="#FFFFFF" /> : null}
            </Pressable>
            <View style={{ flex: 1 }}>
              <Text style={{ fontWeight: '700', color: isDone ? t.muted : t.text, textDecorationLine: isDone ? 'line-through' : 'none' }}>{st.title}</Text>
              {!isDone ? <Text style={{ color: t.muted, fontSize: 13 }}>{hint(st.id, st.hint)}</Text> : null}
            </View>
            {!isDone && a ? <Button size="sm" kind="secondary" title={a.label} onPress={a.run} /> : null}
          </View>
        );
      })}
    </View>
  );
}
