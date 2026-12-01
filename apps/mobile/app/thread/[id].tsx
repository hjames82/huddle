import React from 'react';
import { useLocalSearchParams } from 'expo-router';
import { ThreadView } from '../../src/screens/ThreadView';
import { useAdoptIntoPane } from '../../src/layout/panes';

/** A thread as a full screen; moves into the detail pane when the window becomes wide (see ChannelScreen). */
export default function ThreadScreen() {
  const { id, focus, pane } = useLocalSearchParams<{ id: string; focus?: string; pane?: string }>();
  useAdoptIntoPane(pane);
  return <ThreadView id={id} focus={focus || undefined} />;
}
