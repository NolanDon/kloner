"use client";

import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { User } from "firebase/auth";

// Firebase Auth is loaded lazily, after the page is interactive, so the auth
// bundle and its iframe do not block first paint on public pages like the
// homepage. Signed-in behavior is unchanged: the same subscription runs,
// just after hydration instead of in the first bundle.

export type UserTier = "free" | "pro" | "agency" | "enterprise" | null;

type AuthContextType = {
    user: (User & Record<string, any>) | null;
    loading: boolean;
    isAdmin: boolean;
    userTier: UserTier;
};

export const AuthContext = createContext<AuthContextType | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
    const [user, setUser] = useState<(User & Record<string, any>) | null>(null);
    const [loading, setLoading] = useState(true);
    const [isAdmin, setIsAdmin] = useState(false);
    const [userTier, setUserTier] = useState<UserTier>(null);

    const bootstrappedOnceRef = useRef(false);

    useEffect(() => {
        let unsub: (() => void) | undefined;
        let cancelled = false;
        void (async () => {
            const { onIdTokenChanged, getIdTokenResult } = await import("firebase/auth");
            const { auth, db } = await import("@/lib/firebase");
            const { doc, getDoc } = await import("firebase/firestore");
            const { bootstrapServerSession, resetAuthClientCaches } = await import("@/lib/auth-client");
            if (cancelled || !auth) {
                setLoading(false);
                return;
            }
            unsub = onIdTokenChanged(auth, async (authUser) => {
            try {
                if (authUser) {
                    // Switching accounts in the same tab should start from a clean
                    // client auth cache so stale CSRF/session state cannot leak across users.
                    resetAuthClientCaches();

                    // no forced refresh here; if token refresh fails, keep the
                    // signed-in user and fall back to conservative defaults.
                    let tokenResult: Awaited<ReturnType<typeof getIdTokenResult>> | null = null;
                    try {
                        tokenResult = await getIdTokenResult(authUser);
                    } catch (err) {
                        console.warn("[auth-provider] Firebase token refresh failed; using fallback auth state", err);
                    }

                    let firestoreData: Record<string, any> = {};
                    try {
                        const snap = await getDoc(doc(db, "users", authUser.uid));
                        if (snap.exists()) firestoreData = snap.data() || {};
                    } catch { }

                    setUser(Object.assign(authUser, firestoreData));
                    setIsAdmin(!!tokenResult?.claims?.admin);
                    setUserTier((tokenResult?.claims?.userTier as UserTier) || "free");

                    // Establish the server session cookie at most once per page load
                    // (and then rely on the global de-dupe + throttle in bootstrapServerSession).
                    if (!bootstrappedOnceRef.current) {
                        bootstrappedOnceRef.current = true;
                        void bootstrapServerSession({
                            forceRefresh: false,
                            minIntervalMs: 30 * 60 * 1000,
                            timeoutMs: 12_000,
                            reason: "auth_provider_init",
                        });
                    }
                } else {
                    resetAuthClientCaches();
                    setUser(null);
                    setIsAdmin(false);
                    setUserTier(null);
                    bootstrappedOnceRef.current = false;
                }
            } finally {
                setLoading(false);
            }
        });
        })();
        return () => {
            cancelled = true;
            unsub?.();
        };
    }, []);

    const value = useMemo(() => ({ user, loading, isAdmin, userTier }), [user, loading, isAdmin, userTier]);
    return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

// Optional: convenient re-export so both imports work
export function useAuthFromProvider() {
    const ctx = useContext(AuthContext);
    if (!ctx) throw new Error("useAuth must be used within an AuthProvider");
    return ctx;
}
