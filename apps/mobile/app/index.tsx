import React from 'react';
import { Redirect } from 'expo-router';
import { useStore } from '../src/store';
import { Loading } from '../src/components/ui';

/** Entry: route to sign-in, the workspace picker, or the app. */
export default function Index() {
  const { state } = useStore();
  if (!state.ready) return <Loading />;
  if (!state.user) return <Redirect href="/sign-in" />;
  if (!state.workspace) return <Redirect href="/workspaces" />;
  return <Redirect href="/today" />;
}
