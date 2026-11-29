import React, { useEffect, useState } from 'react';
import { Alert, View } from 'react-native';
import { maskedSecret, type AiKeyCheck, type WorkspaceAiSettings } from '@huddle/shared';
import { api, errorMessage } from '../api';
import { useTheme } from '../theme';
import { useInbox } from '../inbox';
import { Button, Field, Icon, Text, useToast } from './ui';
import { OwnerOnlyLabel } from './HardenBits';

/**
 * Admin → Policies → AI (workspace admins): this workspace's own Anthropic API key. Write-only:
 * the app only ever sees "•••• abcd". Entered in a secure field, checked with "Verify".
 */
export function AiKeySection({ workspaceId, readOnly = false }: { workspaceId: string; /** harden: only owners change the key */ readOnly?: boolean }) {
  const t = useTheme();
  const toast = useToast();
  const inbox = useInbox();
  const [s, setS] = useState<WorkspaceAiSettings | null>(null);
  const [key, setKey] = useState('');
  const [editing, setEditing] = useState(false);
  const [check, setCheck] = useState<AiKeyCheck | null>(null);
  const [busy, setBusy] = useState<'save' | 'verify' | 'remove' | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.workspaceAi(workspaceId).then(setS).catch((e) => setError(errorMessage(e)));
  }, [workspaceId]);

  async function run(kind: 'save' | 'verify' | 'remove', fn: () => Promise<void>) {
    setBusy(kind);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }
  const save = (apiKey: string | null) =>
    run(apiKey ? 'save' : 'remove', async () => {
      setS(await api.setWorkspaceAiKey(workspaceId, apiKey));
      setKey('');
      setEditing(false);
      setCheck(null);
      inbox.reload().catch(() => {});
      toast(apiKey ? 'API key saved' : 'API key removed');
    });

  if (!s) return <View style={{ paddingHorizontal: 16, paddingVertical: 8 }}>{error ? <Text style={{ color: t.danger }}>{error}</Text> : null}</View>;
  return (
    <View style={{ paddingHorizontal: 16, paddingVertical: 8, gap: 10 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <Icon name="key" size={18} color={t.accentInk} />
        <View style={{ flex: 1 }}>
          <Text style={{ fontSize: 16, fontWeight: '700' }}>Anthropic API key</Text>
          <Text style={{ color: t.muted, fontSize: 13, lineHeight: 18 }}>
            {s.key.set ? `${maskedSecret(s.key)} · ${s.configured ? 'ready' : 'not working'}` : s.keySource === 'server' ? 'Using the server’s key' : 'Not set — AI buttons are hidden'}
          </Text>
        </View>
      </View>
      <Text style={{ color: t.muted, fontSize: 13, lineHeight: 18 }}>
        From platform.claude.com → API keys. Stored encrypted and never shown again; members never see it. Only messages the person asking can see are sent to Claude.
      </Text>
      {readOnly ? (
        <OwnerOnlyLabel />
      ) : editing || !s.key.set ? (
        <>
          <Field
            value={key}
            onChangeText={(v) => (setKey(v), setCheck(null))}
            placeholder="sk-ant-…"
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            textContentType="password"
            accessibilityLabel="Anthropic API key"
            containerStyle={{ marginBottom: 0 }}
          />
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Button size="sm" kind="secondary" title="Verify" loading={busy === 'verify'} disabled={!key.trim() || !!busy} onPress={() => run('verify', async () => setCheck(await api.verifyWorkspaceAiKey(workspaceId, key.trim())))} />
            <Button size="sm" title="Save key" loading={busy === 'save'} disabled={!key.trim() || !!busy} onPress={() => save(key.trim())} />
            {s.key.set ? <Button size="sm" kind="ghost" title="Cancel" onPress={() => (setEditing(false), setKey(''), setCheck(null))} /> : null}
          </View>
        </>
      ) : (
        <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
          <Button size="sm" kind="secondary" icon="check-circle" title="Verify key" loading={busy === 'verify'} disabled={!!busy} onPress={() => run('verify', async () => setCheck(await api.verifyWorkspaceAiKey(workspaceId)))} />
          <Button size="sm" kind="secondary" title="Replace" disabled={!!busy} onPress={() => setEditing(true)} />
          <Button
            size="sm"
            kind="ghost"
            title="Remove"
            disabled={!!busy}
            onPress={() =>
              Alert.alert('Remove the API key?', 'AI summaries stop working in this workspace until a new key is added.', [
                { text: 'Cancel', style: 'cancel' },
                { text: 'Remove', style: 'destructive', onPress: () => save(null) },
              ])
            }
          />
        </View>
      )}
      {check ? (
        <View style={{ flexDirection: 'row', gap: 6, alignItems: 'flex-start' }} accessibilityLiveRegion="polite">
          <Icon name={check.ok ? 'check-circle' : 'alert-circle'} size={16} color={check.ok ? t.accentInk : t.danger} style={{ marginTop: 2 }} />
          <Text style={{ flex: 1, color: check.ok ? t.text : t.danger, fontSize: 14, lineHeight: 20 }}>{check.message}</Text>
        </View>
      ) : null}
      {error ? <Text style={{ color: t.danger, fontSize: 14 }}>{error}</Text> : null}
    </View>
  );
}
