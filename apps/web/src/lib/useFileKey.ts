import { useSyncExternalStore } from 'react';
import { api } from './api';

/**
 * scale: re-render when the file key rotates, so every file / image / avatar URL on screen is
 * re-signed before it expires (api.fileUrl and api.avatarSrc sign with the current key).
 */
export function useFileKey(): number {
  return useSyncExternalStore((cb) => api.onFileKeyChange(cb), api.fileKeySnapshot, api.fileKeySnapshot);
}
