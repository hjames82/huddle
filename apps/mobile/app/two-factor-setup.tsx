import React from 'react';
import { Alert, ScrollView } from 'react-native';
import { Text } from '../src/ui/Text';
import { router, useLocalSearchParams } from 'expo-router';
import { errorMessage } from '../src/api';
import { useStore } from '../src/store';
import { useTheme } from '../src/theme';
import { TwoFactorSetupFlow } from '../src/components/AuthBits';
import { readable } from '../src/layout/adaptive';

/** Turn on 2FA — opened from Account & security, or when a workspace requires it (?wid=). */
export default function TwoFactorSetupScreen() {
  const t = useTheme();
  const { actions } = useStore();
  const { wid } = useLocalSearchParams<{ wid?: string }>();
  return (
    <ScrollView style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={[{ padding: 20, paddingBottom: 40 }, readable()]} keyboardShouldPersistTaps="handled">
      {wid ? (
        <Text style={{ color: t.text, fontSize: 15, marginBottom: 14 }}>
          This workspace requires two-factor authentication. Set it up to continue — it takes a minute.
        </Text>
      ) : null}
      <TwoFactorSetupFlow
        onCancel={() => router.back()}
        onDone={async () => {
          if (!wid) return router.back();
          try {
            await actions.selectWorkspace(wid);
            router.replace('/home');
          } catch (e) {
            Alert.alert('Could not open the workspace', errorMessage(e));
            router.replace('/workspaces');
          }
        }}
      />
    </ScrollView>
  );
}
