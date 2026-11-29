import React, { useEffect, useState } from 'react';
import { router } from 'expo-router';
import { api } from '../api';
import { useStore } from '../store';
import { ListRow } from '../components/ui';

/** "Ask Huddle AI" in the You tab, shown only when the assistant is available in this workspace. */
export function AskAiRow() {
  const { state } = useStore();
  const wid = state.workspace?.id;
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    if (!wid) return;
    api
      .assistantInfo(wid)
      .then((i) => setAvailable(i.available))
      .catch(() => setAvailable(false));
  }, [wid]);
  if (!available) return null;
  return <ListRow icon="cpu" title="Ask Huddle AI" subtitle="Questions about your conversations" onPress={() => router.push('/ask')} chevron />;
}
