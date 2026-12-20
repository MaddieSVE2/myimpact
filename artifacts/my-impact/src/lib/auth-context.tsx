import { createContext, useContext, useState, useEffect, ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { setSentryUser } from "@/lib/sentry";
import { hasSignedInHint, setSignedInHint } from "./signed-in-hint";
import { BASE } from "@/lib/api";


export type VoicePersona = "alloy" | "nova" | "shimmer" | "echo" | "fable" | "onyx";
export type VoiceAccent = "neutral" | "british";

interface User {
  id: string;
  email: string;
  displayName: string | null;
  createdAt?: string;
  emailDigestOptIn?: boolean;
  voiceEnabled?: boolean;
  voicePersona?: VoicePersona;
  voiceAccent?: VoiceAccent;
  preferredLocale?: "en" | "cy";
  gamificationEnabled?: boolean;
  birthMonth?: number | null;
  birthYear?: number | null;
  isMinor?: boolean | null;
  needsBirthDate?: boolean;
}

interface DemoLoginResult {
  user: User;
  orgRedirect: boolean;
}

interface MagicLinkResult {
  instantLogin: boolean;
  user?: User;
  orgRedirect?: boolean;
}

interface AuthContextType {
  isLoggedIn: boolean;
  user: User | null;
  isLoading: boolean;
  /**
   * Show guest content: signed out, or still checking in a browser that has
   * never been signed in. Public pages use it rather than isLoading so they
   * render as prerendered, while a returning member still sees a neutral
   * placeholder until their session is checked.
   */
  showsGuestContent: boolean;
  requestMagicLink: (
    email: string,
    returnTo?: string,
    options?: { marketingOptIn?: boolean },
  ) => Promise<MagicLinkResult>;
  demoLogin: (email: string) => Promise<DemoLoginResult>;
  updateProfile: (fields: {
    displayName?: string | null;
    emailDigestOptIn?: boolean;
    voiceEnabled?: boolean;
    voicePersona?: VoicePersona;
    voiceAccent?: VoiceAccent;
    preferredLocale?: "en" | "cy";
    gamificationEnabled?: boolean;
    birthMonth?: number;
    birthYear?: number;
  }) => Promise<void>;
  refreshUser: () => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType>({
  isLoggedIn: false,
  user: null,
  isLoading: true,
  showsGuestContent: false,
  requestMagicLink: async (_e: string, _r?: string, _o?: { marketingOptIn?: boolean }) => ({ instantLogin: false }),
  demoLogin: async () => { throw new Error("Not implemented") as Error & { status: number }; },
  updateProfile: async () => {},
  refreshUser: async () => {},
  logout: async () => {},
});

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  // There is no session request during build-time rendering. Starting in the
  // settled guest state lets public pages emit their complete guest content.
  const [isLoading, setIsLoading] = useState(typeof window !== "undefined");
  // Read once: whether this browser was signed in on a previous visit.
  const [signedInBefore] = useState(hasSignedInHint);
  const queryClient = useQueryClient();

  useEffect(() => {
    fetch(`${BASE}/api/auth/me`, { credentials: "include" })
      .then((r) => r.json())
      .then((data) => setUser(data.user ?? null))
      .catch(() => setUser(null))
      .finally(() => setIsLoading(false));
  }, []);

  useEffect(() => {
    setSentryUser(user ? { id: user.id } : null);
  }, [user]);

  // After the server's push key is replaced, a browser that already has
  // reminders switched on must subscribe again. Loaded on demand to keep it
  // out of the main bundle.
  const userId = user?.id;
  useEffect(() => {
    if (!userId) return;
    void import("@/lib/push-client").then((m) => m.refreshPushSubscriptionIfKeyChanged());
  }, [userId]);

  useEffect(() => {
    if (!isLoading) setSignedInHint(!!user);
  }, [isLoading, user]);

  const requestMagicLink = async (
    email: string,
    returnTo?: string,
    options?: { marketingOptIn?: boolean },
  ): Promise<MagicLinkResult> => {
    const res = await fetch(`${BASE}/api/auth/request`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({
        email,
        returnTo: returnTo ?? null,
        marketingOptIn: options?.marketingOptIn === true,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error ?? "Failed to send magic link") as Error & {
        undeliverable?: boolean;
      };
      // Server knows (via Resend bounce/suppression reports) that email to
      // this address cannot be delivered — the login page shows dedicated
      // guidance instead of a generic error.
      if (data.emailUndeliverable) err.undeliverable = true;
      throw err;
    }
    if (data.instantLogin && data.user) {
      const u: User = { ...data.user, displayName: data.user.displayName ?? null };
      // Clear cached queries before switching accounts so no data from a
      // previously signed-in user can leak into the new session.
      queryClient.clear();
      setUser(u);
      return { instantLogin: true, user: u, orgRedirect: !!data.orgRedirect };
    }
    return { instantLogin: false };
  };

  const demoLogin = async (email: string): Promise<DemoLoginResult> => {
    if (import.meta.env.VITE_ENABLE_DEMO_LOGIN !== "true") {
      const err = new Error("Demo login is not available") as Error & { status: number };
      err.status = 403;
      throw err;
    }
    const res = await fetch(`${BASE}/api/auth/demo-login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ email }),
    });
    const data = await res.json();
    if (!res.ok) {
      const err = new Error(data.error ?? "Demo login failed") as Error & { status: number };
      err.status = res.status;
      throw err;
    }
    const u: User = { ...data.user, displayName: data.user.displayName ?? null };
    // Clear cached queries before switching accounts so no data from a
    // previously signed-in user can leak into the new session.
    queryClient.clear();
    setUser(u);
    return { user: u, orgRedirect: !!data.orgRedirect };
  };

  const updateProfile = async (fields: {
    displayName?: string | null;
    emailDigestOptIn?: boolean;
    voiceEnabled?: boolean;
    voicePersona?: VoicePersona;
    voiceAccent?: VoiceAccent;
    preferredLocale?: "en" | "cy";
    gamificationEnabled?: boolean;
    birthMonth?: number;
    birthYear?: number;
  }) => {
    const res = await fetch(`${BASE}/api/auth/me`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify(fields),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error ?? "Failed to update profile");
    }
    setUser(data.user);
  };

  const refreshUser = async () => {
    try {
      const res = await fetch(`${BASE}/api/auth/me`, { credentials: "include" });
      const data = await res.json();
      setUser(data.user ?? null);
    } catch {
      // Keep the current user on transient failures.
    }
  };

  const logout = async () => {
    await fetch(`${BASE}/api/auth/logout`, { method: "POST", credentials: "include" });
    setUser(null);
    // Drop all cached query data so the next account never sees the previous
    // account's organisation members, activities or stats.
    queryClient.clear();
  };

  return (
    <AuthContext.Provider value={{ isLoggedIn: !!user, user, isLoading, showsGuestContent: !user && (!isLoading || !signedInBefore), requestMagicLink, demoLogin, updateProfile, refreshUser, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
