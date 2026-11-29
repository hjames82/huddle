import React from 'react';
import { Redirect } from 'expo-router';
import { isAdmin } from '@huddle/shared';
import { useStore } from '../store';
import { Loading } from '../ui/primitives';

/** Wraps admin screens: non-admins (or a role change mid-session) bounce to the app. */
export function AdminOnly({ children }: { children: React.ReactNode }) {
  const { state } = useStore();
  // Opened from a link on a cold start: wait for the workspace before deciding.
  if (!state.ready) return <Loading />;
  if (!state.workspace || !isAdmin(state.workspace.role)) return <Redirect href="/" />;
  return <>{children}</>;
}
