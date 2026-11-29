import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { io, type Socket } from 'socket.io-client';
import type { ClientToServerEvents, ServerToClientEvents } from '@huddle/shared';
import { API_URL } from '../lib/api';
import { useAuth } from './auth';

export type HSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

const Ctx = createContext<{ socket: HSocket | null; connected: boolean }>({ socket: null, connected: false });

/** One Socket.IO connection per signed-in session. */
export function SocketProvider({ children }: { children: ReactNode }) {
  const { token } = useAuth();
  const [socket, setSocket] = useState<HSocket | null>(null);
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    if (!token) return;
    // Empty API_URL = same origin (production behind the reverse proxy).
    const s: HSocket = io(API_URL || window.location.origin, { auth: { token }, transports: ['websocket', 'polling'] });
    s.on('connect', () => setConnected(true));
    s.on('disconnect', () => setConnected(false));
    setSocket(s);
    return () => {
      s.close();
      setSocket(null);
      setConnected(false);
    };
  }, [token]);

  return <Ctx.Provider value={{ socket, connected }}>{children}</Ctx.Provider>;
}

export function useSocket() {
  return useContext(Ctx);
}

/** Subscribe to a server event for the lifetime of the component; handler may change freely. */
export function useSocketEvent<E extends keyof ServerToClientEvents>(event: E, handler: ServerToClientEvents[E]) {
  const { socket } = useSocket();
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    if (!socket) return;
    const fn = ((...args: unknown[]) => (ref.current as (...a: unknown[]) => void)(...args)) as any;
    socket.on(event, fn);
    return () => {
      socket.off(event, fn);
    };
  }, [socket, event]);
}
