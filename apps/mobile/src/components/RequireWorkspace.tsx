import React, { useEffect, useState } from 'react';
import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { errorMessage } from '../api';
import { useStore } from '../store';
import { EmptyState, Loading } from '../ui/primitives';

/**
 * Gate for screens that need the selected workspace (modals such as /browse, /new-channel,
 * /new-dm, /invite-*). Opened directly — a cold start, a deep link, a web reload — the store may
 * still be bootstrapping, the person may be signed out, or no workspace may be selected yet; the
 * screen itself only renders once `state.workspace` is set, so it can rely on it.
 *
 * A `?w=<workspaceId>` param (links from another workspace) switches to that workspace first.
 */
export function RequireWorkspace({ children }: { children: React.ReactNode }) {
  const { state, actions } = useStore();
  const { w } = useLocalSearchParams<{ w?: string }>();
  const want = typeof w === 'string' && w ? w : null;
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const needsSwitch = !!want && state.ready && !!state.user && state.workspace?.id !== want;

  useEffect(() => {
    if (!needsSwitch || !want) return;
    let live = true;
    setError(null);
    actions.selectWorkspace(want).catch((e) => live && setError(errorMessage(e)));
    return () => {
      live = false;
    };
  }, [needsSwitch, want, attempt]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!state.ready) return <Loading />;
  if (!state.user) return <Redirect href="/sign-in" />;
  if (error)
    return (
      <EmptyState
        icon="alert-circle"
        title="This workspace isn’t available"
        body={error}
        action={{ label: 'Try again', onPress: () => setAttempt((n) => n + 1) }}
      />
    );
  if (needsSwitch) return <Loading />;
  // Bootstrap is done (it selects the saved workspace before `ready`): none is selected.
  if (!state.workspace)
    return (
      <EmptyState
        icon="grid"
        title="Choose a workspace"
        body="Pick a workspace first, then try again."
        action={{ label: 'Workspaces', onPress: () => router.replace('/workspaces') }}
      />
    );
  return <>{children}</>;
}

/** Leave a modal for another screen: dismiss it when there's a stack under it, else replace it (cold start). */
export function leaveModalTo(href: string) {
  if (router.canDismiss()) {
    router.dismiss();
    router.push(href as never);
  } else router.replace(href as never);
}
