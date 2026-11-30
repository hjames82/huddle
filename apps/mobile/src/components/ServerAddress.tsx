import React, { useState } from 'react';
import { Pressable, View } from 'react-native';
import { Text } from '../ui/Text';
import { useTheme } from '../theme';
import { api } from '../api';
import { apiUrl, normalizeServerUrl, probeServer, saveServerUrl, serverMissing } from '../config';
import { Button, ErrorText, Field, Icon } from './ui';

/**
 * Sign-in screen: which Huddle server this app talks to. Shown as a quiet row ("Server:
 * chat.acme.com · Change"), opened automatically when the build has no server baked in.
 * The address is checked (GET /health) before it is saved.
 */
export function ServerAddress({ onChanged }: { onChanged: () => void }) {
  const t = useTheme();
  const missing = serverMissing();
  const [open, setOpen] = useState(missing);
  const [value, setValue] = useState(missing ? '' : apiUrl());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    const url = normalizeServerUrl(value);
    if (!url) return setError('Enter a server address, like chat.acme.com or 192.168.1.20:8080');
    setBusy(true);
    setError(null);
    const probe = await probeServer(url);
    setBusy(false);
    if (!probe.ok) return setError(probe.reason);
    api.setBaseUrl(await saveServerUrl(url));
    setOpen(false);
    onChanged();
  }

  if (!open)
    return (
      <Pressable
        onPress={() => setOpen(true)}
        accessibilityRole="button"
        accessibilityLabel={`Server ${apiUrl()}. Change server`}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 12, marginTop: 16, justifyContent: 'center' }}
      >
        <Icon name="server" size={14} color={t.muted} />
        <Text style={{ color: t.muted, fontSize: 13 }} numberOfLines={1}>
          {apiUrl().replace(/^https?:\/\//, '')}
        </Text>
        <Text style={{ color: t.accentInk, fontSize: 13, fontWeight: '700' }}>Change</Text>
      </Pressable>
    );

  return (
    <View style={{ marginBottom: 20, padding: 14, borderRadius: 14, backgroundColor: t.accentSoft, gap: 8 }}>
      <Text style={{ fontWeight: '700' }}>{missing ? 'Which Huddle server?' : 'Server'}</Text>
      <Text style={{ color: t.muted, fontSize: 13, lineHeight: 18 }}>
        The address you open Huddle at in a browser, for example chat.acme.com, or your computer’s address and port when it runs on your network (192.168.1.20:8080).
      </Text>
      <Field
        value={value}
        onChangeText={setValue}
        placeholder="chat.acme.com"
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
        returnKeyType="done"
        onSubmitEditing={save}
        accessibilityLabel="Server address"
      />
      <ErrorText>{error}</ErrorText>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <View style={{ flex: 1 }}>
          <Button title="Connect" onPress={save} loading={busy} disabled={!value.trim()} />
        </View>
        {!missing ? (
          <View style={{ flex: 1 }}>
            <Button kind="ghost" title="Cancel" onPress={() => (setOpen(false), setError(null), setValue(apiUrl()))} />
          </View>
        ) : null}
      </View>
    </View>
  );
}
