import React, { useState } from 'react';
import { Alert, ScrollView, View } from 'react-native';
import { describeChangeCount, matchingPreset, POLICY_PRESETS, type PolicyPreset, type SettingChange } from '@huddle/shared';
import { api, errorMessage } from '../../src/api';
import { useStore } from '../../src/store';
import { useTheme } from '../../src/theme';
import { AdminOnly } from '../../src/components/AdminOnly';
import { Button, Icon, ListRow, Sheet, Tag, Text, useToast } from '../../src/components/ui';
import { readable } from '../../src/layout/adaptive';

const ICONS = { simple: 'users', company: 'layers', client: 'globe' } as const;

function Presets() {
  const t = useTheme();
  const { state, actions } = useStore();
  const ws = state.workspace!;
  const toast = useToast();
  const [open, setOpen] = useState<PolicyPreset | null>(null);
  const [changes, setChanges] = useState<SettingChange[] | null>(null);
  const [busy, setBusy] = useState(false);
  const current = matchingPreset(ws.settings);

  async function preview(p: PolicyPreset) {
    setOpen(p);
    setChanges(null);
    try {
      setChanges((await api.previewPreset(ws.id, p.id)).changes);
    } catch (e) {
      setOpen(null);
      Alert.alert('Error', errorMessage(e));
    }
  }
  async function apply() {
    if (!open) return;
    setBusy(true);
    try {
      const r = await api.applyPreset(ws.id, open.id);
      await actions.reloadWorkspace();
      toast(`${open.name} applied — ${r.changes.length} changed`);
      setOpen(null);
    } catch (e) {
      Alert.alert('Could not apply', errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScrollView style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={[{ paddingVertical: 12 }, readable()]}>
      <Text style={{ color: t.muted, fontSize: 14, lineHeight: 20, paddingHorizontal: 16, marginBottom: 8 }}>
        Start from the setup closest to how you work, then fine-tune in Policies. You’ll see every change before it’s applied.
      </Text>
      {POLICY_PRESETS.map((p) => (
        <ListRow
          key={p.id}
          icon={ICONS[p.id]}
          title={p.name}
          subtitle={p.summary}
          numberOfLines={3}
          right={current === p.id ? <Tag label="Current" tone="accent" /> : undefined}
          chevron
          onPress={() => preview(p)}
        />
      ))}
      <Sheet visible={!!open} onClose={() => setOpen(null)} title={open?.name}>
        <View style={{ padding: 16, gap: 10 }}>
          {!changes ? (
            <Text style={{ color: t.muted }}>Checking your settings…</Text>
          ) : (
            <>
              <Text style={{ fontSize: 15, fontWeight: '700' }}>{describeChangeCount(changes.length) + (changes.length ? ':' : '')}</Text>
              {changes.map((c) => (
                <View key={c.key} style={{ borderTopWidth: 1, borderTopColor: t.border, paddingTop: 8 }}>
                  <Text style={{ fontSize: 14 }}>{c.label}</Text>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 }}>
                    <Text style={{ color: t.muted, fontSize: 14, textDecorationLine: 'line-through' }}>{c.fromLabel}</Text>
                    <Icon name="arrow-right" size={14} color={t.muted} />
                    <Text style={{ fontSize: 14, fontWeight: '700' }}>{c.toLabel}</Text>
                  </View>
                </View>
              ))}
              <Button title="Apply preset" onPress={apply} loading={busy} disabled={changes.length === 0} />
            </>
          )}
        </View>
      </Sheet>
    </ScrollView>
  );
}

export default function Screen() {
  return (
    <AdminOnly>
      <Presets />
    </AdminOnly>
  );
}
