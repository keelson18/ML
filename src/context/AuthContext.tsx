import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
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

  const fetchProfile = useCallback(async (userId: string) => {
    const nextProfile = await authApi.fetchProfile(userId);
    setProfile(nextProfile);
    return nextProfile;
  }, []);

  const applySession = useCallback(async (nextSession: Session | null) => {
    const restoredProfile = nextSession ? await fetchProfile(nextSession.user.id) : null;
    setSession(nextSession);
    if (nextSession) {
      setUser({ id: nextSession.user.id, email: nextSession.user.email ?? '', lastSignInAt: nextSession.user.last_sign_in_at });
      setProfile(restoredProfile);
    } else {
      setUser(null);
      setProfile(null);
    }
  }, [fetchProfile]);

  useEffect(() => {
    void supabase.auth.getSession().then(async ({ data }) => {
      await applySession(data.session);
      setLoading(false);
    }).catch(() => setLoading(false));
    const { data: sub } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setLoading(true);
      queueMicrotask(() => { void applySession(nextSession).finally(() => setLoading(false)); });
    });
    return () => sub.subscription.unsubscribe();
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
      setSession(result.session);
      setUser(result.user);
      if (result.profile) {
        setProfile({
          id: result.profile.id,
          role: result.profile.role as UserRole,
          displayName: result.profile.displayName,
          avatarUrl: result.profile.avatarUrl,
          createdAt: result.profile.createdAt,
        });
      }
      return { error: null };
    } catch (e) {
      return { error: e instanceof Error ? e.message : 'Sign in failed' };
    }
  };

  const signOut = async () => {
    await supabase.auth.signOut();
    setSession(null);
    setUser(null);
    setProfile(null);
  };

  const refreshProfile = async () => {
    if (user) await fetchProfile(user.id);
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
