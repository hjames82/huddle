import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { User } from '@huddle/shared';
import { api, tokenStore } from '../lib/api';
import { forgetWebPush } from '../lib/webpush';

interface AuthState {
  user: User | null;
  token: string | null;
  loading: boolean;
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (email: string, password: string, displayName: string) => Promise<void>;
  signOut: () => void;
  setUser: (u: User) => void;
}

const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [token, setToken] = useState<string | null>(tokenStore.get());
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(!!token);

  useEffect(() => {
    if (!token) {
      setLoading(false);
      return;
    }
    let live = true;
    api
      .me()
      .then((r) => live && setUser(r.user))
      .catch(() => {
        if (!live) return;
        tokenStore.set(null);
        setToken(null);
      })
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [token]);

  const accept = (r: { token: string; user: User }) => {
    tokenStore.set(r.token);
    setUser(r.user);
    setToken(r.token);
  };

  const signIn = useCallback(async (email: string, password: string) => accept(await api.login({ email, password })), []);
  const signUp = useCallback(
    async (email: string, password: string, displayName: string) => accept(await api.register({ email, password, displayName })),
    [],
  );
  const signOut = useCallback(() => {
    forgetWebPush(); // stop browser push to this device for the account signing out
    tokenStore.set(null);
    setToken(null);
    setUser(null);
  }, []);

  const value = useMemo(() => ({ user, token, loading, signIn, signUp, signOut, setUser }), [user, token, loading, signIn, signUp, signOut]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const c = useContext(Ctx);
  if (!c) throw new Error('useAuth outside provider');
  return c;
}
