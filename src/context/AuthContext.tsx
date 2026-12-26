import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { supabase, type Session } from '../lib/supabase';
import { authApi } from '../api';
import type { UserProfile, UserRole } from '../lib/types';

interface AuthCtx {
  session: Session | null;
  user: { id: string; email: string; lastSignInAt?: string } | null;
  profile: UserProfile | null;
  loading: boolean;
  signUp: (email: string, password: string, role?: UserRole, metadata?: { first_name?: string; last_name?: string; phone?: string }) => Promise<{ error: string | null }>;
  signIn: (email: string, password: string) => Promise<{ error: string | null }>;
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<void>;
}

const Ctx = createContext<AuthCtx>({} as AuthCtx);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [user, setUser] = useState<{ id: string; email: string; lastSignInAt?: string } | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const sessionRevisionRef = useRef(0);
  const activeUserIdRef = useRef<string | null>(null);

  const applySession = useCallback(async (nextSession: Session | null): Promise<boolean> => {
    const requestId = ++sessionRevisionRef.current;
    const nextUserId = nextSession?.user.id ?? null;
    const previousUserId = activeUserIdRef.current;
    activeUserIdRef.current = nextUserId;
    setSession(nextSession);
    if (!nextSession) {
      setUser(null);
      setProfile(null);
      return requestId === sessionRevisionRef.current;
    }

    setUser({ id: nextSession.user.id, email: nextSession.user.email ?? '', lastSignInAt: nextSession.user.last_sign_in_at });
    if (previousUserId !== nextUserId) setProfile(null);
    const restoredProfile = await authApi.fetchProfile(nextSession.user.id);
    if (requestId !== sessionRevisionRef.current || activeUserIdRef.current !== nextUserId) return false;
    setProfile(restoredProfile);
    return true;
  }, []);

  useEffect(() => {
    let mounted = true;
    const initialRevision = sessionRevisionRef.current;
    void supabase.auth.getSession().then(async ({ data }) => {
      // An auth event may have delivered a newer identity while getSession was pending.
      if (sessionRevisionRef.current !== initialRevision) return;
      const applied = await applySession(data.session);
      if (mounted && applied) setLoading(false);
    }).catch(() => {
      if (mounted && sessionRevisionRef.current === initialRevision) setLoading(false);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setLoading(true);
      queueMicrotask(() => {
        void applySession(nextSession).then((applied) => {
          if (mounted && applied) setLoading(false);
        });
      });
    });
    return () => {
      mounted = false;
      sessionRevisionRef.current += 1;
      activeUserIdRef.current = null;
      sub.subscription.unsubscribe();
    };
  }, [applySession]);

  const signUp = async (
    email: string,
    password: string,
    _role: UserRole = 'user',
    metadata?: { first_name?: string; last_name?: string; phone?: string },
  ) => {
    try {
      await authApi.signUp(email, password, _role, metadata);
      return { error: null };
    } catch (e) {
      return { error: e instanceof Error ? e.message : 'Sign up failed' };
    }
  };

  const signIn = async (email: string, password: string) => {
    try {
      const result = await authApi.signIn(email, password);
      sessionRevisionRef.current += 1;
      activeUserIdRef.current = result.user.id;
      setSession(result.session);
      setUser(result.user);
      setProfile(result.profile ? {
        id: result.profile.id,
        role: result.profile.role as UserRole,
        displayName: result.profile.displayName,
        avatarUrl: result.profile.avatarUrl,
        createdAt: result.profile.createdAt,
      } : null);
      setLoading(false);
      return { error: null };
    } catch (e) {
      return { error: e instanceof Error ? e.message : 'Sign in failed' };
    }
  };

  const signOut = async () => {
    sessionRevisionRef.current += 1;
    activeUserIdRef.current = null;
    setSession(null);
    setUser(null);
    setProfile(null);
    await supabase.auth.signOut();
  };

  const refreshProfile = async () => {
    const userId = activeUserIdRef.current;
    if (!userId) return;
    const requestId = sessionRevisionRef.current;
    const nextProfile = await authApi.fetchProfile(userId);
    if (requestId === sessionRevisionRef.current && activeUserIdRef.current === userId) {
      setProfile(nextProfile);
    }
  };

  return (
    <Ctx.Provider value={{
      session,
      user,
      profile,
      loading,
      signUp,
      signIn,
      signOut,
      refreshProfile,
    }}>
      {children}
    </Ctx.Provider>
  );
}

// eslint-disable-next-line react-refresh/only-export-components
export const useAuth = () => useContext(Ctx);
