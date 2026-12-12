import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { API_UNAUTHORIZED_EVENT, API_USAGE_CHANGED_EVENT, apiRequest } from "../api/client";
import { getSession, signOut as revokeSession } from "./client";
import type { AuthSession } from "./client";

export type UsageSnapshot = {
  totalBytes: number;
  totalQuotaBytes: number | null;
};

type AuthContextValue = {
  session: AuthSession | null;
  isPending: boolean;
  sessionError: string;
  usage: UsageSnapshot | null;
  signOut: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue>({
  session: null,
  isPending: false,
  sessionError: "",
  usage: null,
  signOut: async () => undefined,
});

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<AuthSession | null>();
  const [sessionError, setSessionError] = useState("");
  const [usage, setUsage] = useState<{ userId: string; summary: UsageSnapshot } | null>(null);
  const pending = useRef<AbortController | null>(null);
  const userId = session?.user.id;

  const clearSession = useCallback((message: string) => {
    pending.current?.abort();
    setSession(null);
    setSessionError(message);
    setUsage(null);
  }, []);

  useEffect(() => {
    const refresh = async () => {
      pending.current?.abort();
      const request = new AbortController();
      pending.current = request;
      try {
        const next = await getSession(request.signal);
        if (request.signal.aborted) return;
        setSession(next);
        setSessionError("");
      } catch {
        if (request.signal.aborted) return;
        // A network hiccup during a background check must not cancel an active transfer.
        setSession((previous) => previous ?? null);
        setSessionError("暂时无法确认登录状态，请检查网络后重试。");
      }
    };
    const unauthorized = () => clearSession("登录已过期，请重新登录。");
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) void refresh();
    };
    void refresh();
    window.addEventListener(API_UNAUTHORIZED_EVENT, unauthorized);
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", restored);
    return () => {
      pending.current?.abort();
      window.removeEventListener(API_UNAUTHORIZED_EVENT, unauthorized);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("pageshow", restored);
    };
  }, [clearSession]);

  useEffect(() => {
    if (!userId) return;
    const controller = new AbortController();
    const refreshUsage = async () => {
      try {
        const summary = await apiRequest<UsageSnapshot>("/v1/usage", {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!controller.signal.aborted) setUsage({ userId, summary });
      } catch {
        // Keep file transfer available when the monthly summary cannot be loaded.
      }
    };
    void refreshUsage();
    window.addEventListener(API_USAGE_CHANGED_EVENT, refreshUsage);
    return () => {
      controller.abort();
      window.removeEventListener(API_USAGE_CHANGED_EVENT, refreshUsage);
    };
  }, [userId]);

  const signOut = async () => {
    await revokeSession();
    clearSession("");
  };

  return (
    <AuthContext.Provider value={{
      session: session ?? null,
      isPending: session === undefined,
      sessionError,
      usage: usage && usage.userId === userId ? usage.summary : null,
      signOut,
    }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
