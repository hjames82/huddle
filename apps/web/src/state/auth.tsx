import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { User } from '@huddle/shared';
import { api, apiWithToken, tokenStore } from '../lib/api';
import { forgetWebPush } from '../lib/webpush';

interface AuthState {
  user: User | null;
  token: string | null;
  loading: boolean;
  /** Resolves to a pending 2FA token when the account needs a code (finish with acceptToken). */
  signIn: (email: string, password: string) => Promise<{ pendingToken: string } | void>;
  /** Use a session token obtained elsewhere (2FA step, Google sign-in). */
  acceptToken: (token: string) => Promise<void>;
  /** inviteToken: signing up from an invite link (lets invite-only servers accept the sign-up). */
  signUp: (email: string, password: string, displayName: string, inviteToken?: string) => Promise<void>;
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
    // scale: the file key (signed file URLs) arrives with the user, so images load on first paint.
    Promise.all([api.me(), api.startFileKeys()])
      .then(([r]) => live && setUser(r.user))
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
    async (email: string, password: string, displayName: string, inviteToken?: string) => accept(await api.register({ email, password, displayName, inviteToken })),
    [],
  );
  const signOut = useCallback(() => {
    // Stop browser push to this device first (needs the session), then revoke the session.
    const session = apiWithToken(tokenStore.get());
    void forgetWebPush().finally(() => session.signOut().catch(() => {}));
    tokenStore.set(null);
    api.stopFileKeys(); // scale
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
