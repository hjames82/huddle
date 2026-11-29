import React, { useEffect, useState } from 'react';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { api, errorMessage } from '../../../../../../src/api';
import { useStore } from '../../../../../../src/store';
import { Empty, Loading } from '../../../../../../src/components/ui';

/**
 * Message links: https://<host>/w/:wid/c/:cid/m/:mid and huddle://w/:wid/c/:cid/m/:mid.
 * Switches workspace if needed, then opens the channel (or the reply's thread) at the message.
 */
export default function MessageLink() {
  const { wid, cid, mid } = useLocalSearchParams<{ wid: string; cid: string; mid: string }>();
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
        const { message } = await api.getMessage(wid, mid);
        if (!live) return;
        if (message.parentId && !message.alsoInChannel) router.replace(`/thread/${message.parentId}?focus=${message.id}`);
        else router.replace(`/channel/${message.channelId ?? cid}?focus=${message.id}`);
      } catch (e) {
        if (live) setError(errorMessage(e));
      }
    })();
    return () => {
      live = false;
    };
  }, [state.ready, state.user?.id, wid, cid, mid]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      <Stack.Screen options={{ title: 'Message' }} />
      {error ? <Empty title="This message isn’t available" body="It may have been deleted, or it’s in a conversation you can’t see." /> : <Loading />}
    </>
  );
}
