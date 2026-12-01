import React from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { ChannelView } from '../../src/screens/ChannelView';
import { useAdoptIntoPane } from '../../src/layout/panes';

/**
 * A conversation as a full screen (compact windows, or opened from outside a list). When the
 * window becomes wide and this was opened from a tab with a detail pane, it moves into the pane.
 */
export default function ChannelScreen() {
  const { id, focus, pane } = useLocalSearchParams<{ id: string; focus?: string; pane?: string }>();
  useAdoptIntoPane(pane);
  return <ChannelView id={id} focus={focus || undefined} onClearFocus={() => router.setParams({ focus: '' })} />;
}
