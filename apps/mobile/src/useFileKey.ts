import { useSyncExternalStore } from 'react';
import { api } from './api';

/**
 * scale: re-render when the file key rotates, so images, avatars and files keep loading through
 * fresh signed URLs (the session token never goes in a URL).
 */
export function useFileKey(): number {
  return useSyncExternalStore((cb) => api.onFileKeyChange(cb), api.fileKeySnapshot, api.fileKeySnapshot);
}
