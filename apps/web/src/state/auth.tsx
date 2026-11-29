import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { User } from '@huddle/shared';
import { api, tokenStore } from '../lib/api';

interface AuthState {
  user: User | null;
  token: string | null;
  loading: boolean;
  /** Resolves to a pending 2FA token when the account needs a code (finish with acceptToken). */
  signIn: (email: string, password: string) => Promise<{ pendingToken: string } | void>;
  /** Use a session token obtained elsewhere (2FA step, Google sign-in). */
  acceptToken: (token: string) => Promise<void>;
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

  const signIn = useCallback(async (email: string, password: string) => {
    const r = await api.signIn({ email, password });
    if (r.twoFactorRequired) return { pendingToken: r.pendingToken };
    accept(r);
  }, []);
  const acceptToken = useCallback(async (t: string) => {
    tokenStore.set(t);
    setLoading(true);
    setToken(t);
  }, []);
  const signUp = useCallback(
    async (email: string, password: string, displayName: string) => accept(await api.register({ email, password, displayName })),
    [],
  );
  const signOut = useCallback(() => {
    api.signOut().catch(() => {}); // revoke this session on the server
    tokenStore.set(null);
    setToken(null);
    setUser(null);
  }, []);

  const value = useMemo(
    () => ({ user, token, loading, signIn, acceptToken, signUp, signOut, setUser }),
    [user, token, loading, signIn, acceptToken, signUp, signOut],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const c = useContext(Ctx);
  if (!c) throw new Error('useAuth outside provider');
  return c;
}
