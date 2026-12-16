import { useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";

import { api } from "@/api/client";
import { unwrap } from "@/api/problem";

import { AuthContext, type AuthState, type AuthStatus } from "./auth-context";
import { tokenStore, type Session } from "./token-store";

function statusOf(session: Session | null): AuthStatus {
  return session ? "authenticated" : "anonymous";
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const userId = useRef(tokenStore.current?.user.id ?? null);
  const [session, setSession] = useState<Session | null>(tokenStore.current);
  const [status, setStatus] = useState<AuthStatus>(tokenStore.current ? "authenticated" : "loading");

  useEffect(() => {
    const unsubscribe = tokenStore.subscribe((next) => {
      const nextId = next?.user.id ?? null;
      if (userId.current !== nextId) {
        void queryClient.cancelQueries();
        queryClient.clear();
        userId.current = nextId;
      }
      setSession(next);
      setStatus(statusOf(next));
    });
    if (!tokenStore.current) {
      void tokenStore.refresh().then((restored) => setStatus(statusOf(restored)));
    }
    return unsubscribe;
  }, [queryClient]);

  const login = useCallback(async (email: string, password: string) => {
    const response = unwrap(await api.POST("/api/v1/auth/login", { body: { email, password } }));
    tokenStore.setFromResponse(response);
  }, []);

  const logout = useCallback(async () => {
    await api.POST("/api/v1/auth/logout").catch(() => undefined);
    tokenStore.clear();
  }, []);

  const value = useMemo<AuthState>(
    () => ({ status, user: session?.user ?? null, login, logout }),
    [status, session, login, logout],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
