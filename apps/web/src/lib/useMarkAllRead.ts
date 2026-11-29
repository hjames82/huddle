import { useCallback } from 'react';
import { api } from './api';
import { useWorkspace } from '../state/workspace';

/** "All read": mark every channel read (other devices follow via channel.read events). */
export function useMarkAllRead() {
  const { wid, refreshChannels } = useWorkspace();
  return useCallback(async () => {
    await api.markAllRead(wid);
    await refreshChannels();
  }, [wid, refreshChannels]);
}
