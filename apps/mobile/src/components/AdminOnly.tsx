import React from 'react';
import { Redirect } from 'expo-router';
import { isAdmin } from '@huddle/shared';
import { useStore } from '../store';

/** Wraps admin screens: non-admins (or a role change mid-session) bounce to the app. */
export function AdminOnly({ children }: { children: React.ReactNode }) {
  const { state } = useStore();
  if (!state.workspace || !isAdmin(state.workspace.role)) return <Redirect href="/" />;
  return <>{children}</>;
}
