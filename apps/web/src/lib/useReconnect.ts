import { useEffect, useRef } from 'react';
import { useSocket } from '../state/socket';

/**
 * Runs `fn` whenever the socket comes back after a disconnect (not on the first connect),
 * so views can reload anything that may have been missed while offline.
 */
export function useOnReconnect(fn: () => void) {
  const { connected } = useSocket();
  const ref = useRef(fn);
  ref.current = fn;
  const wasDown = useRef(false);
  const seenUp = useRef(false);
  useEffect(() => {
    if (!connected) {
      if (seenUp.current) wasDown.current = true;
      return;
    }
    seenUp.current = true;
    if (wasDown.current) {
      wasDown.current = false;
      ref.current();
    }
  }, [connected]);
}
