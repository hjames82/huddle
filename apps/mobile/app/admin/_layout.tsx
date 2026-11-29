import React from 'react';
import { Redirect, Stack } from 'expo-router';
import { isAdmin } from '@huddle/shared';
import { useStore } from '../../src/store';

export default function AdminLayout() {
  const { state } = useStore();
  if (!state.workspace || !isAdmin(state.workspace.role)) return <Redirect href="/" />;
  return (
    <Stack screenOptions={{ headerBackTitle: 'Back' }}>
      <Stack.Screen name="index" options={{ title: 'Admin' }} />
      <Stack.Screen name="members" options={{ title: 'Members & invites' }} />
      <Stack.Screen name="policies" options={{ title: 'Policies' }} />
      <Stack.Screen name="audit" options={{ title: 'Audit log' }} />
    </Stack>
  );
}
