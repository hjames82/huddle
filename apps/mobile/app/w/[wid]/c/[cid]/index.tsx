import React, { useEffect, useState } from 'react';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { errorMessage } from '../../../../../src/api';
import { useStore } from '../../../../../src/store';
import { Empty, Loading } from '../../../../../src/components/ui';

/**
 * Conversation links: huddle://w/:wid/c/:cid (and https://<host>/w/:wid/c/:cid).
 * Used by notifications without a specific message. Switches workspace if needed.
 */
export default function ChannelLink() {
  const { wid, cid } = useLocalSearchParams<{ wid: string; cid: string }>();
  const { state, actions } = useStore();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!state.ready) return;
    if (!state.user) {
      router.replace('/sign-in');
      return;
    }
    let live = true;
    (async () => {
      try {
        if (state.workspace?.id !== wid) await actions.selectWorkspace(wid);
        if (live) router.replace(`/channel/${cid}`);
      } catch (e) {
        if (live) setError(errorMessage(e));
      }
    })();
    return () => {
      live = false;
    };
  }, [state.ready, state.user?.id, wid, cid]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      <Stack.Screen options={{ title: 'Conversation' }} />
      {error ? <Empty title="This conversation isn’t available" body={error} /> : <Loading />}
    </>
  );
}
